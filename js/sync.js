/**
 * Модуль многопользовательской онлайн-синхронизации в реальном времени.
 * Поддерживает:
 * 1) Firebase Firestore (onSnapshot) — синхронизация между любыми устройствами и браузерами при хостинге на GitHub Pages.
 * 2) BroadcastChannel + storage event — мгновенная синхронизация между вкладками в локальном режиме.
 */
import { FIREBASE_CONFIG, IS_CLOUD_ENABLED, STORAGE_KEY, SYNC_CHANNEL_NAME } from './config.js';

export class RealtimeSyncEngine {
  constructor(onRemotePatch) {
    this.onRemotePatch = onRemotePatch;
    this.clientId = 'client_' + Math.random().toString(36).slice(2, 10);
    this.app = null;
    this.db = null;
    this.auth = null;
    this.firestoreFns = null;
    this.authFns = null;
    this.unsubscribes = [];
    this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(SYNC_CHANNEL_NAME) : null;

    if (this.channel) {
      this.channel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.senderId === this.clientId) return;
        this.onRemotePatch(msg);
      };
    }

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        this.onRemotePatch({ type: 'FULL_STATE_REFRESH', senderId: 'storage_event' });
      }
    });
  }

  async initCloud() {
    if (!IS_CLOUD_ENABLED) {
      return { mode: 'local', connected: false };
    }
    try {
      const [
        { initializeApp },
        { getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, onSnapshot },
        { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged }
      ] = await Promise.all([
        import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'),
        import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js')
      ]);

      this.app = initializeApp(FIREBASE_CONFIG);
      this.db = getFirestore(this.app);
      this.auth = getAuth(this.app);
      this.firestoreFns = {
        doc,
        getDoc,
        setDoc,
        updateDoc,
        deleteDoc,
        collection,
        query,
        where,
        getDocs,
        onSnapshot
      };
      this.authFns = {
        signInWithEmailAndPassword,
        signOut,
        onAuthStateChanged
      };

      return { mode: 'firebase', connected: true };
    } catch (err) {
      console.error('Firebase init error:', err);
      return { mode: 'local', connected: false, error: err.message };
    }
  }

  onAuthStateChange(callback) {
    if (!this.auth || !this.authFns?.onAuthStateChanged) return () => {};
    return this.authFns.onAuthStateChanged(this.auth, callback);
  }

  async signInCloud(email, password) {
    if (!this.auth || !this.authFns) return null;
    const cred = await this.authFns.signInWithEmailAndPassword(this.auth, email, password);
    return cred.user;
  }

  async signOutCloud() {
    if (!this.auth || !this.authFns?.signOut) return;
    await this.authFns.signOut(this.auth);
  }

  async fetchUserProfileFromFirestore(firebaseUser, fallbackEmail = '') {
    const email = (firebaseUser?.email || fallbackEmail || '').trim().toLowerCase();
    if (!this.db || !this.firestoreFns) {
      return { uid: firebaseUser?.uid || '', email, role: 'user' };
    }

    const { doc, getDoc, collection, query, where, getDocs } = this.firestoreFns;

    // 1. Основной путь: документ users/{uid}
    if (firebaseUser?.uid) {
      try {
        const byUidSnap = await getDoc(doc(this.db, 'users', firebaseUser.uid));
        if (byUidSnap.exists()) {
          return {
            uid: firebaseUser.uid,
            email,
            ...byUidSnap.data()
          };
        }
      } catch (err) {
        console.warn('Ошибка чтения users/{uid}:', err);
      }
    }

    // 2. Запасной путь: поиск документа в users по полю email
    if (email) {
      try {
        const q = query(collection(this.db, 'users'), where('email', '==', email));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          return {
            uid: firebaseUser?.uid || docSnap.id,
            email,
            ...docSnap.data()
          };
        }
      } catch (err) {
        console.warn('Ошибка поиска пользователя по email в users:', err);
      }
    }

    return {
      uid: firebaseUser?.uid || '',
      email,
      role: 'user',
      warehouseAccess: 'wh_kharkiv',
      departmentAccess: 'Скан/Сборка/Упаковка',
      employeeId: ''
    };
  }

  async saveUserPermissionToFirestore(userPayload) {
    if (!this.db || !this.firestoreFns) return;
    const { doc, setDoc, collection, query, where, getDocs } = this.firestoreFns;
    const cleanEmail = (userPayload.email || '').trim().toLowerCase();
    if (!cleanEmail) return;

    let targetRef = null;

    if (userPayload.uid) {
      targetRef = doc(this.db, 'users', userPayload.uid);
    } else {
      const q = query(collection(this.db, 'users'), where('email', '==', cleanEmail));
      const snap = await getDocs(q);
      targetRef = !snap.empty ? snap.docs[0].ref : doc(this.db, 'users', cleanEmail);
    }

    await setDoc(targetRef, {
      ...userPayload,
      email: cleanEmail,
      _lastUpdatedBy: this.clientId,
      _updatedAt: Date.now()
    }, { merge: true });
  }

  subscribeToWorkspace(periodKey) {
    this.clearCloudSubscriptions();
    if (!this.db || !this.firestoreFns) return;

    const { doc, onSnapshot, collection } = this.firestoreFns;

    // 1. Подписка на общие метаданные (склады, сотрудники, роли, закрытые месяцы)
    const metaRef = doc(this.db, 'wms_workspace', 'meta');
    const unsubMeta = onSnapshot(metaRef, (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data._lastUpdatedBy === this.clientId) return;
      this.onRemotePatch({ type: 'META_UPDATED', payload: data });
    });
    this.unsubscribes.push(unsubMeta);

    // 2. Подписка на табель выбранного месяца в реальном времени
    const recordsCol = collection(this.db, 'wms_workspace', 'periods', periodKey);
    const unsubRecords = onSnapshot(recordsCol, (snapshot) => {
      snapshot.docChanges().forEach((change) => {
        const empId = change.doc.id;
        const data = change.doc.data();
        if (data._lastUpdatedBy === this.clientId) return;

        this.onRemotePatch({
          type: 'RECORD_UPDATED',
          periodKey,
          empId,
          payload: data
        });
      });
    });
    this.unsubscribes.push(unsubRecords);
  }

  clearCloudSubscriptions() {
    this.unsubscribes.forEach(unsub => {
      try { unsub(); } catch (_) {}
    });
    this.unsubscribes = [];
  }

  async pushCellPatch(periodKey, empId, day, cellData, fullEmpRecord) {
    const patchMsg = {
      type: 'CELL_PATCH',
      senderId: this.clientId,
      periodKey,
      empId,
      day,
      cellData
    };

    if (this.channel) {
      this.channel.postMessage(patchMsg);
    }

    if (this.db && this.firestoreFns) {
      const { doc, setDoc } = this.firestoreFns;
      const recRef = doc(this.db, 'wms_workspace', 'periods', periodKey, empId);
      await setDoc(recRef, {
        ...fullEmpRecord,
        _lastUpdatedBy: this.clientId,
        _updatedAt: Date.now()
      }, { merge: true });
    }
  }

  async pushMetaState(metaState) {
    if (this.channel) {
      this.channel.postMessage({
        type: 'META_UPDATED',
        senderId: this.clientId,
        payload: metaState
      });
    }

    if (this.db && this.firestoreFns) {
      const { doc, setDoc } = this.firestoreFns;
      const metaRef = doc(this.db, 'wms_workspace', 'meta');
      await setDoc(metaRef, {
        ...metaState,
        _lastUpdatedBy: this.clientId,
        _updatedAt: Date.now()
      }, { merge: true });
    }
  }
}
