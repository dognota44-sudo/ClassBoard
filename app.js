// ================= FIREBASE IMPORTS =================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, collection, addDoc,
  deleteDoc, query, orderBy, onSnapshot, serverTimestamp, increment,
  arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ================= 🔧 PASTE YOUR EXISTING firebaseConfig HERE =================
const firebaseConfig = {
  apiKey: "AIzaSyBd-ZKb3epdrx1Xzg5SsnmsKwPZ4u9JjWY",
  authDomain: "classboard-e3556.firebaseapp.com",
  projectId: "classboard-e3556",
  storageBucket: "classboard-e3556.firebasestorage.app",
  messagingSenderId: "200052302977",
  appId: "1:200052302977:web:00e7c9e938e8db14509980",
  measurementId: "G-ELGJ7H7R0Z"
};
// ==============================================================================

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ================= STATE =================
const NOTE_COLORS = ["#fff3a3", "#ffd6e7", "#c8f7c5", "#bde0fe", "#ffdfba", "#e0c3fc"];
const MAX_IMAGE_CHARS = 600000;    // post and reply images
const MAX_AVATAR_CHARS = 250000;   // profile picture
const MAX_BANNER_CHARS = 600000;   // profile banner

let selectedColor = NOTE_COLORS[0];
let currentUser = null;
let profile = null;
let allUsers = [];
let posts = [];
let replies = [];
let threadPostId = null;
let unsubscribers = [];
let unsubThread = null;
let pendingName = null;
let pendingPostImage = "";
let pendingReplyImage = "";
let draftPhoto = "";               // profile picture being edited
let draftBanner = "";              // profile banner being edited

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

function formatDate(item) {
  const ms = item.createdAt?.toMillis ? item.createdAt.toMillis() : Date.now();
  return new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

const isTeacher = () => profile?.role === "teacher";
const canDelete = (item) => item.authorId === currentUser?.uid || isTeacher();
const userById = (id) => allUsers.find((u) => u.id === id);

function showView(name) {
  $("auth-view").classList.toggle("hidden", name !== "auth");
  $("app-view").classList.toggle("hidden", name !== "app");
}

function cleanupListeners() {
  unsubscribers.forEach((unsub) => unsub());
  unsubscribers = [];
  if (unsubThread) { unsubThread(); unsubThread = null; }
  threadPostId = null;
  replies = [];
  $("thread-modal").classList.add("hidden");
}

// Shows the profile picture if there is one, otherwise the initials
function avatarHTML(user, size = "") {
  const cls = `avatar ${size}`.trim();
  if (user?.photo) {
    return `<img class="${cls}" src="${esc(user.photo)}" alt="" />`;
  }
  return `<div class="${cls}" style="background:${esc(user?.avatarColor || "#ddd")}">${esc(initials(user?.name))}</div>`;
}

// Shows the banner image if there is one, otherwise the avatar color
function bannerCss(user) {
  return user?.banner
    ? `background: center / cover no-repeat url("${user.banner}")`
    : `background: ${user?.avatarColor || "#ddd"}`;
}

// Name + avatar + date, used on notes and announcements
function authorTag(item) {
  const author = userById(item.authorId) || { name: item.authorName };
  return `
    <span class="author">
      ${avatarHTML(author, "xs")}
      <span>— ${esc(item.authorName)}<br><small>${formatDate(item)}</small></span>
    </span>`;
}

// ================= LIKES =================
function likeBtn(attr, id, likes = []) {
  const liked = likes.includes(currentUser?.uid);
  return `
    <button class="like-btn ${liked ? "liked" : ""}" data-${attr}="${id}" title="${liked ? "Unlike" : "Like"}">
      ${liked ? "❤️" : "🤍"} ${likes.length}
    </button>`;
}

async function toggleLike(ref, likes = []) {
  if (!currentUser) return;
  const uid = currentUser.uid;
  try {
    await updateDoc(ref, {
      likes: likes.includes(uid) ? arrayRemove(uid) : arrayUnion(uid)
    });
  } catch (err) {
    alert("Could not like: " + err.message);
  }
}

// ================= IMAGE HELPERS =================
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read that image.")); };
    img.src = url;
  });
}

// For sticky notes and replies: keeps the full picture, shrinks it to fit
async function compressImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  const img = await loadImage(file);

  const steps = [[1000, 0.8], [800, 0.7], [600, 0.6], [400, 0.5]];
  for (const [maxSide, quality] of steps) {
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= MAX_IMAGE_CHARS) return url;
  }
  throw new Error("That image is too large. Try a smaller photo.");
}

// For profile pictures and banners: center-crops to a shape, then shrinks to fit
async function processImage(file, aspectW, aspectH, maxW, maxChars) {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  const img = await loadImage(file);
  const ratio = aspectW / aspectH;

  let sw = img.width, sh = img.height, sx = 0, sy = 0;
  if (img.width / img.height > ratio) {
    sw = img.height * ratio;
    sx = (img.width - sw) / 2;
  } else {
    sh = img.width / ratio;
    sy = (img.height - sh) / 2;
  }

  let width = Math.min(maxW, Math.round(sw));
  let height = Math.round(width / ratio);

  for (let attempt = 0; attempt < 6; attempt++) {
    for (const quality of [0.85, 0.7, 0.55]) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= maxChars) return url;
    }
    width = Math.round(width * 0.8);
    height = Math.round(height * 0.8);
  }
  throw new Error("That image is too large. Try a smaller photo.");
}

function renderPreview(el, dataUrl) {
  el.innerHTML = dataUrl
    ? `<div class="preview-wrap">
         <img src="${dataUrl}" alt="Attachment preview" />
         <button type="button" class="btn small" data-clear>✕ Remove image</button>
       </div>`
    : "";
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

  let snap = await getDoc(userRef);
  if (!snap.exists()) {
    const name = pendingName || user.displayName || user.email.split("@")[0];
    await setDoc(userRef, {
      name,
      role: "student",
      subject: "",
      bio: "",
      avatarColor: "#ffd6e7",
      createdAt: serverTimestamp()
    });
    pendingName = null;
    snap = await getDoc(userRef);
  }
  profile = snap.data();

  unsubscribers.push(onSnapshot(userRef, (s) => {
    profile = s.data();
    updateUserUI();
  }));

  unsubscribers.push(onSnapshot(
    query(collection(db, "posts"), orderBy("createdAt", "desc")),
    (s) => {
      posts = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderBoard();
      if (threadPostId) renderThread();
    },
    (err) => console.error("Posts error:", err)
  ));

  unsubscribers.push(onSnapshot(collection(db, "users"), (s) => {
    allUsers = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderRoster();
    renderBoard();
    if (threadPostId) renderThread();
  }));

  renderColorPicker();
  fillProfileForm();
  updateUserUI();
  showView("app");
});

// ================= USER UI =================
function updateUserUI() {
  if (!profile) return;

  $("user-badge").innerHTML = `
    ${avatarHTML(profile, "xs")}
    <span>${esc(profile.name)}${isTeacher() ? " (Teacher)" : ""}</span>`;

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
  draftPhoto = profile.photo || "";
  draftBanner = profile.banner || "";
  renderProfilePreview();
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

// ================= COMPOSER IMAGE =================
$("post-image").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    pendingPostImage = await compressImage(file);
    renderPreview($("post-preview"), pendingPostImage);
  } catch (err) {
    alert(err.message);
    e.target.value = "";
  }
});

$("post-preview").addEventListener("click", (e) => {
  if (!e.target.closest("[data-clear]")) return;
  pendingPostImage = "";
  $("post-image").value = "";
  renderPreview($("post-preview"), "");
});

// ================= POSTING =================
$("post-btn").addEventListener("click", async () => {
  const text = $("post-text").value.trim();
  const type = $("post-type").value;

  if (!text && !pendingPostImage) return;
  if (type === "announcement" && !isTeacher()) {
    alert("Only teachers can post announcements.");
    return;
  }

  $("post-btn").disabled = true;
  try {
    await addDoc(collection(db, "posts"), {
      type,
      text,
      image: pendingPostImage,
      color: type === "note" ? selectedColor : "#fff8e1",
      authorId: currentUser.uid,
      authorName: profile.name,
      replyCount: 0,
      createdAt: serverTimestamp()
    });
    $("post-text").value = "";
    $("post-image").value = "";
    pendingPostImage = "";
    renderPreview($("post-preview"), "");
  } catch (err) {
    alert("Could not post: " + err.message);
  } finally {
    $("post-btn").disabled = false;
  }
});

// ================= BOARD RENDERING =================
function renderAnnouncement(p) {
  return `
    <div class="announcement">
      <h3>📢 Announcement</h3>
      ${p.image ? `<img class="note-img" src="${esc(p.image)}" alt="Attached image" />` : ""}
      ${p.text ? `<p>${esc(p.text)}</p>` : ""}
      <div class="note-meta">
        ${authorTag(p)}
        <div class="note-actions">
          ${likeBtn("like", p.id, p.likes)}
          ${canDelete(p) ? `<button class="delete-btn" data-delete="${p.id}" title="Delete">🗑️</button>` : ""}
        </div>
      </div>
    </div>`;
}

function renderNote(p) {
  // Small deterministic tilt so notes look stuck on a board
  const tilt = ((p.id.charCodeAt(0) + p.id.charCodeAt(1)) % 7) - 3;
  const count = p.replyCount || 0;
  return `
    <div class="note" data-open="${p.id}" style="background:${esc(p.color)}; transform: rotate(${tilt}deg)">
      ${p.image ? `<img class="note-img" src="${esc(p.image)}" alt="Attached image" />` : ""}
      ${p.text ? `<p>${esc(p.text)}</p>` : ""}
      <div class="note-meta">
        ${authorTag(p)}
        <div class="note-actions">
          ${likeBtn("like", p.id, p.likes)}
          <button class="reply-btn" data-open="${p.id}" title="Open thread">💬 ${count}</button>
          ${canDelete(p) ? `<button class="delete-btn" data-delete="${p.id}" title="Delete">🗑️</button>` : ""}
        </div>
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

// Board clicks: delete, like, or open a thread
$("board").addEventListener("click", async (e) => {
  const del = e.target.closest("[data-delete]");
  if (del) {
    if (!confirm("Delete this post and its replies?")) return;
    try {
      await deleteDoc(doc(db, "posts", del.dataset.delete));
    } catch (err) {
      alert("Could not delete: " + err.message);
    }
    return;
  }

  const like = e.target.closest("[data-like]");
  if (like) {
    const post = posts.find((p) => p.id === like.dataset.like);
    if (post) await toggleLike(doc(db, "posts", post.id), post.likes);
    return;
  }

  const open = e.target.closest("[data-open]");
  if (open) openThread(open.dataset.open);
});

// ================= THREAD (REPLIES) =================
function openThread(postId) {
  if (unsubThread) unsubThread();
  threadPostId = postId;
  replies = [];
  $("thread-modal").classList.remove("hidden");

  unsubThread = onSnapshot(
    query(collection(db, "posts", postId, "replies"), orderBy("createdAt", "asc")),
    (s) => {
      replies = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderThread();
    },
    (err) => {
      console.error("Replies error:", err);
      $("thread-replies").innerHTML = `<p class="muted center">Could not load replies.</p>`;
    }
  );
  renderThread();
}

function closeThread() {
  if (unsubThread) { unsubThread(); unsubThread = null; }
  threadPostId = null;
  replies = [];
  pendingReplyImage = "";
  $("reply-text").value = "";
  $("reply-image").value = "";
  renderPreview($("reply-preview"), "");
  $("thread-modal").classList.add("hidden");
}

function renderThread() {
  const post = posts.find((p) => p.id === threadPostId);
  if (!post) { closeThread(); return; }

  $("thread-original").innerHTML = `
    <div class="thread-original" style="background:${esc(post.color)}">
      ${post.image ? `<img class="thread-img" src="${esc(post.image)}" alt="Attached image" />` : ""}
      ${post.text ? `<p>${esc(post.text)}</p>` : ""}
      <div class="reply-foot">${likeBtn("like", post.id, post.likes)}</div>
      <small>— ${esc(post.authorName)} · ${formatDate(post)}</small>
    </div>`;

  const box = $("thread-replies");
  if (!replies.length) {
    box.innerHTML = `<p class="muted center">No replies yet. Start the conversation 💬</p>`;
    return;
  }

  box.innerHTML = replies.map((r) => {
    const author = userById(r.authorId) || { name: r.authorName };
    return `
      <div class="reply ${r.authorId === currentUser.uid ? "mine" : ""}">
        <div class="reply-head">
          <span class="author">${avatarHTML(author, "xs")}<strong>${esc(r.authorName)}</strong></span>
          <small>${formatDate(r)}</small>
          ${canDelete(r) ? `<button class="reply-delete" data-id="${r.id}" title="Delete reply">🗑️</button>` : ""}
        </div>
        ${r.image ? `<img class="reply-img" src="${esc(r.image)}" alt="Attached image" />` : ""}
        ${r.text ? `<p>${esc(r.text)}</p>` : ""}
        <div class="reply-foot">${likeBtn("rlike", r.id, r.likes)}</div>
      </div>`;
  }).join("");

  box.scrollTop = box.scrollHeight;
}

$("thread-close").addEventListener("click", closeThread);

// One handler for everything inside the thread popup
$("thread-modal").addEventListener("click", async (e) => {
  if (e.target.id === "thread-modal") {
    closeThread();
    return;
  }
  if (!threadPostId) return;

  // Like the original sticky note
  const likePost = e.target.closest("[data-like]");
  if (likePost) {
    const post = posts.find((p) => p.id === threadPostId);
    if (post) await toggleLike(doc(db, "posts", post.id), post.likes);
    return;
  }

  // Like a reply
  const likeReply = e.target.closest("[data-rlike]");
  if (likeReply) {
    const r = replies.find((x) => x.id === likeReply.dataset.rlike);
    if (r) await toggleLike(doc(db, "posts", threadPostId, "replies", r.id), r.likes);
    return;
  }

  // Delete a reply
  const del = e.target.closest(".reply-delete");
  if (del) {
    if (!confirm("Delete this reply?")) return;
    try {
      await deleteDoc(doc(db, "posts", threadPostId, "replies", del.dataset.id));
      await updateDoc(doc(db, "posts", threadPostId), { replyCount: increment(-1) });
    } catch (err) {
      alert("Could not delete: " + err.message);
    }
  }
});

// Reply image
$("reply-image").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    pendingReplyImage = await compressImage(file);
    renderPreview($("reply-preview"), pendingReplyImage);
  } catch (err) {
    alert(err.message);
    e.target.value = "";
  }
});

$("reply-preview").addEventListener("click", (e) => {
  if (!e.target.closest("[data-clear]")) return;
  pendingReplyImage = "";
  $("reply-image").value = "";
  renderPreview($("reply-preview"), "");
});

// Send reply
$("reply-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("reply-text").value.trim();
  if (!text && !pendingReplyImage) return;
  if (!threadPostId) return;

  const sendBtn = $("reply-send");
  sendBtn.disabled = true;
  try {
    await addDoc(collection(db, "posts", threadPostId, "replies"), {
      text,
      image: pendingReplyImage,
      authorId: currentUser.uid,
      authorName: profile.name,
      createdAt: serverTimestamp()
    });
    await updateDoc(doc(db, "posts", threadPostId), { replyCount: increment(1) });

    $("reply-text").value = "";
    $("reply-image").value = "";
    pendingReplyImage = "";
    renderPreview($("reply-preview"), "");
  } catch (err) {
    alert("Could not send reply: " + err.message);
  } finally {
    sendBtn.disabled = false;
  }
});

// ================= PROFILE: PICTURE & BANNER =================
function renderProfilePreview() {
  const color = $("profile-color").value || "#ffd6e7";
  const preview = {
    name: $("profile-name").value.trim() || profile?.name,
    photo: draftPhoto,
    avatarColor: color
  };
  $("avatar-preview").innerHTML = avatarHTML(preview, "lg");
  $("banner-preview").style.background = draftBanner
    ? `center / cover no-repeat url("${draftBanner}")`
    : color;
}

$("profile-name").addEventListener("input", renderProfilePreview);
$("profile-color").addEventListener("input", renderProfilePreview);

$("photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    draftPhoto = await processImage(file, 1, 1, 256, MAX_AVATAR_CHARS);
    renderProfilePreview();
  } catch (err) {
    alert(err.message);
  }
  e.target.value = "";
});

$("banner-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    draftBanner = await processImage(file, 4, 1, 1000, MAX_BANNER_CHARS);
    renderProfilePreview();
  } catch (err) {
    alert(err.message);
  }
  e.target.value = "";
});

$("photo-remove").addEventListener("click", () => {
  draftPhoto = "";
  renderProfilePreview();
});

$("banner-remove").addEventListener("click", () => {
  draftBanner = "";
  renderProfilePreview();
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
      avatarColor: $("profile-color").value,
      photo: draftPhoto,
      banner: draftBanner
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
      <div class="roster-banner" style="${esc(bannerCss(u))}"></div>
      <div class="roster-body">
        ${avatarHTML(u, "lg")}
        <strong>${esc(u.name || "Unnamed")}</strong><br>
        ${u.role === "teacher" ? `<span class="badge">Teacher</span>` : ""}
        <p class="muted">${esc(u.subject || "No subject yet")}</p>
      </div>
    </div>`).join("");
}

$("roster").addEventListener("click", (e) => {
  const card = e.target.closest(".roster-card");
  if (!card) return;
  const u = userById(card.dataset.id);
  if (!u) return;

  $("modal-content").innerHTML = `
    <div class="modal-banner" style="${esc(bannerCss(u))}"></div>
    <div class="modal-body">
      ${avatarHTML(u, "lg")}
      <h2>${esc(u.name || "Unnamed")}</h2>
      ${u.role === "teacher" ? `<span class="badge">Teacher</span>` : ""}
      <p><strong>Subject:</strong> ${esc(u.subject || "—")}</p>
      <p>${esc(u.bio || "No bio yet.")}</p>
      <button class="btn primary" id="close-modal" style="margin-top:16px;">Close</button>
    </div>`;
  $("modal").classList.remove("hidden");
});

$("modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.id === "close-modal") {
    $("modal").classList.add("hidden");
  }
});
