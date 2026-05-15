import { initializeApp } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-analytics.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/12.13.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAgjzN5b_LglRVS_NU2Pp9kG3meXnqCKXI",
    authDomain: "mcharo-tech.firebaseapp.com",
    projectId: "mcharo-tech",
    storageBucket: "mcharo-tech.firebasestorage.app",
    messagingSenderId: "1061144112399",
    appId: "1:1061144112399:web:4f73c9509a0e59829ae27a",
    measurementId: "G-CZK7NWXZX8"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

window.mcharoFirebase = {
    app,
    auth,
    db,
    config: firebaseConfig
};

isSupported()
    .then((supported) => {
        if (supported) {
            const analytics = getAnalytics(app);
            window.mcharoFirebase.analytics = analytics;
        }
    })
    .catch(() => {
        // Analytics is optional, so the app should still load if unsupported.
    });

export { app, auth, db, firebaseConfig };
