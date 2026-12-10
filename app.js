// ================= FIREBASE IMPORTS =================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, collection, addDoc,
  deleteDoc, query, orderBy, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ================= 🔧 PASTE YOUR FIREBASE CONFIG HERE =================
const firebaseConfig = {
    apiKey: "AIzaSyBd-ZKb3epdrx1Xzg5SsnmsKwPZ4u9JjWY",
    authDomain: "classboard-e3556.firebaseapp.com",
    projectId: "classboard-e3556",
    storageBucket: "classboard-e3556.firebasestorage.app",
    messagingSenderId: "200052302977",
    appId: "1:200052302977:web:00e7c9e938e8db14509980",
    measurementId: "G-ELGJ7H7R0Z"
  };
// ======================================================================

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ================= STATE =================
const NOTE_COLORS = ["#fff3a3", "#ffd6e7", "#c8f7c5", "#bde0fe", "#ffdfba", "#e0c3fc"];
let selectedColor = NOTE_COLORS[0];
let currentUser = null;
let profile = null;          // my Firestore user doc
let allUsers = [];           // all user docs (roster)
let posts = [];              // all board posts
let unsubscribers = [];      // listeners to clean up on logout
let pendingName = null;      // name typed during signup

// ================= HELPERS =================
const $ = (id) => document.getElementById(id);

function esc(str = "") {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function initials(name = "") {
  return name.split(" ").filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
}

function formatDate(post) {
  const ms = post.createdAt?.toMillis ? post.createdAt.toMillis() : Date.now();
  return new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

const isTeacher = () => profile?.role === "teacher";

function showView(name) {
  $("auth-view").classList.toggle("hidden", name !== "auth");
  $("app-view").classList.toggle("hidden", name !== "app");
}

function cleanupListeners() {
  unsubscribers.forEach((unsub) => unsub());
  unsubscribers = [];
}

// ================= AUTH UI TOGGLES =================
$("show-signup").addEventListener("click", (e) => {
  e.preventDefault();
  $("login-form").classList.add("hidden");
  $("signup-form").classList.remove("hidden");
  $("auth-error").textContent = "";
});

$("show-login").addEventListener("click", (e) => {
  e.preventDefault();
  $("signup-form").classList.add("hidden");
  $("login-form").classList.remove("hidden");
  $("auth-error").textContent = "";
});

// ================= LOGIN / SIGNUP / LOGOUT =================
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, $("login-email").value.trim(), $("login-password").value);
  } catch (err) {
    $("auth-error").textContent = err.message.replace("Firebase: ", "");
  }
});

$("signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").textContent = "";
  pendingName = $("signup-name").value.trim();
  try {
    await createUserWithEmailAndPassword(
      auth, $("signup-email").value.trim(), $("signup-password").value
    );
    // onAuthStateChanged will create the Firestore profile using pendingName
  } catch (err) {
    pendingName = null;
    $("auth-error").textContent = err.message.replace("Firebase: ", "");
  }
});

$("logout-btn").addEventListener("click", () => signOut(auth));

// ================= MAIN AUTH LISTENER =================
onAuthStateChanged(auth, async (user) => {
  cleanupListeners();

  if (!user) {
    currentUser = null;
    profile = null;
    showView("auth");
    return;
  }

  currentUser = user;
  const userRef = doc(db, "users", user.uid);

  // Create the profile document on first login/signup
  let snap = await getDoc(userRef);
  if (!snap.exists()) {
    const name = pendingName || user.displayName || user.email.split("@")[0];
    await setDoc(userRef, {
      name,
      role: "student",          // teachers are promoted manually (see instructions)
      subject: "",
      bio: "",
      avatarColor: "#ffd6e7",
      createdAt: serverTimestamp()
    });
    pendingName = null;
    snap = await getDoc(userRef);
  }
  profile = snap.data();

  // Live listeners
  unsubscribers.push(
    onSnapshot(userRef, (s) => {
      profile = s.data();
      updateUserUI();
    })
  );

  unsubscribers.push(
    onSnapshot(
      query(collection(db, "posts"), orderBy("createdAt", "desc")),
      (s) => {
        posts = s.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderBoard();
      },
      (err) => console.error("Posts error:", err)
    )
  );

  unsubscribers.push(
    onSnapshot(collection(db, "users"), (s) => {
      allUsers = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderRoster();
    })
  );

  renderColorPicker();
  fillProfileForm();
  updateUserUI();
  showView("app");
});

// ================= USER UI =================
function updateUserUI() {
  if (!profile) return;

  $("user-badge").textContent = `${profile.name}${isTeacher() ? " (Teacher)" : ""}`;

  // Only teachers get the announcement option
  const select = $("post-type");
  const previous = select.value || "note";
  select.innerHTML = `
    <option value="note">📝 Sticky note</option>
    ${isTeacher() ? `<option value="announcement">📢 Announcement</option>` : ""}
  `;
  select.value = [...select.options].some((o) => o.value === previous) ? previous : "note";
}

function fillProfileForm() {
  if (!profile) return;
  $("profile-name").value = profile.name || "";
  $("profile-subject").value = profile.subject || "";
  $("profile-bio").value = profile.bio || "";
  $("profile-color").value = profile.avatarColor || "#ffd6e7";
}

// ================= TABS =================
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab-panel").forEach((p) =>
      p.classList.toggle("hidden", p.id !== `tab-${btn.dataset.tab}`)
    );
  });
});

// ================= COLOR PICKER =================
function renderColorPicker() {
  $("color-picker").innerHTML = NOTE_COLORS.map((c) =>
    `<button type="button" class="swatch ${c === selectedColor ? "selected" : ""}"
       style="background:${c}" data-color="${c}" title="Note color"></button>`
  ).join("");
}

$("color-picker").addEventListener("click", (e) => {
  const swatch = e.target.closest(".swatch");
  if (!swatch) return;
  selectedColor = swatch.dataset.color;
  renderColorPicker();
});

// ================= POSTING =================
$("post-btn").addEventListener("click", async () => {
  const text = $("post-text").value.trim();
  const type = $("post-type").value;

  if (!text) return;
  if (type === "announcement" && !isTeacher()) {
    alert("Only teachers can post announcements.");
    return;
  }

  $("post-btn").disabled = true;
  try {
    await addDoc(collection(db, "posts"), {
      type,
      text,
      color: type === "note" ? selectedColor : "#fff8e1",
      authorId: currentUser.uid,
      authorName: profile.name,
      createdAt: serverTimestamp()
    });
    $("post-text").value = "";
  } catch (err) {
    alert("Could not post: " + err.message);
  } finally {
    $("post-btn").disabled = false;
  }
});

// ================= BOARD RENDERING =================
function canDelete(post) {
  return post.authorId === currentUser?.uid || isTeacher();
}

function renderAnnouncement(p) {
  return `
    <div class="announcement">
      <h3>📢 Announcement</h3>
      <p>${esc(p.text)}</p>
      <div class="note-meta">
        <span>— ${esc(p.authorName)} · <small>${formatDate(p)}</small></span>
        ${canDelete(p) ? `<button class="delete-btn" data-id="${p.id}" title="Delete">🗑️</button>` : ""}
      </div>
    </div>`;
}

function renderNote(p) {
  // Small deterministic tilt so notes look stuck on a board
  const tilt = ((p.id.charCodeAt(0) + p.id.charCodeAt(1)) % 7) - 3;
  return `
    <div class="note" style="background:${esc(p.color)}; transform: rotate(${tilt}deg)">
      <p>${esc(p.text)}</p>
      <div class="note-meta">
        <span>— ${esc(p.authorName)}<br><small>${formatDate(p)}</small></span>
        ${canDelete(p) ? `<button class="delete-btn" data-id="${p.id}" title="Delete">🗑️</button>` : ""}
      </div>
    </div>`;
}

function renderBoard() {
  if (!posts.length) {
    $("board").innerHTML = `<p class="empty">The board is empty. Be the first to pin something! 📌</p>`;
    return;
  }
  const announcements = posts.filter((p) => p.type === "announcement");
  const notes = posts.filter((p) => p.type === "note");
  $("board").innerHTML =
    announcements.map(renderAnnouncement).join("") +
    notes.map(renderNote).join("");
}

// Delete (event delegation)
$("board").addEventListener("click", async (e) => {
  const btn = e.target.closest(".delete-btn");
  if (!btn) return;
  if (!confirm("Delete this post?")) return;
  try {
    await deleteDoc(doc(db, "posts", btn.dataset.id));
  } catch (err) {
    alert("Could not delete: " + err.message);
  }
});

// ================= PROFILE SAVE =================
$("profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("profile-name").value.trim();
  const status = $("profile-status");

  try {
    await updateDoc(doc(db, "users", currentUser.uid), {
      name,
      subject: $("profile-subject").value.trim(),
      bio: $("profile-bio").value.trim(),
      avatarColor: $("profile-color").value
    });
    await updateProfile(currentUser, { displayName: name });
    status.style.color = "green";
    status.textContent = "Saved! ✅";
  } catch (err) {
    status.style.color = "red";
    status.textContent = "Error: " + err.message;
  }
  setTimeout(() => (status.textContent = ""), 2500);
});

// ================= ROSTER =================
function renderRoster() {
  const sorted = [...allUsers].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  $("roster").innerHTML = sorted.map((u) => `
    <div class="card roster-card" data-id="${u.id}">
      <div class="avatar" style="background:${esc(u.avatarColor || "#ddd")}">${esc(initials(u.name))}</div>
      <strong>${esc(u.name || "Unnamed")}</strong><br>
      ${u.role === "teacher" ? `<span class="badge">Teacher</span>` : ""}
      <p class="muted">${esc(u.subject || "No subject yet")}</p>
    </div>`).join("");
}

$("roster").addEventListener("click", (e) => {
  const card = e.target.closest(".roster-card");
  if (!card) return;
  const u = allUsers.find((x) => x.id === card.dataset.id);
  if (!u) return;

  $("modal-content").innerHTML = `
    <div class="avatar" style="background:${esc(u.avatarColor || "#ddd")}; margin: 0 auto 12px;">
      ${esc(initials(u.name))}
    </div>
    <h2>${esc(u.name || "Unnamed")}</h2>
    ${u.role === "teacher" ? `<span class="badge">Teacher</span>` : ""}
    <p><strong>Subject:</strong> ${esc(u.subject || "—")}</p>
    <p>${esc(u.bio || "No bio yet.")}</p>
    <button class="btn primary" id="close-modal" style="margin-top:16px;">Close</button>`;
  $("modal").classList.remove("hidden");
});

$("modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.id === "close-modal") {
    $("modal").classList.add("hidden");
  }
});