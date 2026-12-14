// Host (teacher) screen.
let session = store("qa-host"); // { pin, key }
let selected = null;
let state = null;
let shownKey = "";
let deadline = 0;
let pollTimer = null;

// ---------------------------------------------------------------- setup
async function loadCategories() {
  const { categories } = await api("/api/categories");
  const groups = {};
  categories.forEach((c) => (groups[c.group] ||= []).push(c));
  $("#cats").innerHTML = Object.entries(groups)
    .map(([g, list]) => `
      <h2 class="group-title">${esc(g)}</h2>
      <div class="cats">${list.map((c) => c.error
        ? `<div class="card cat broken"><h3>${esc(c.title)}</h3><p class="error">${esc(c.error)}</p></div>`
        : `<div class="card cat" data-id="${esc(c.id)}">
            <h3>${esc(c.title)}</h3>
            <div>${c.level ? `<span class="tag">${esc(c.level)}</span>` : ""}<span class="tag">${c.count} questions</span></div>
            <p class="muted thai" style="margin-top:6px">${esc(c.description)}</p>
          </div>`).join("")}
      </div>`)
    .join("") || `<p class="thai">ยังไม่มีไฟล์คำถามในโฟลเดอร์ questions/</p>`;

  document.querySelectorAll(".cat[data-id]").forEach((el) =>
    el.addEventListener("click", () => {
      document.querySelectorAll(".cat").forEach((x) => x.classList.remove("selected"));
      el.classList.add("selected");
      selected = categories.find((c) => c.id === el.dataset.id);
      $("#chosen").innerHTML = `เลือกแล้ว: <b>${esc(selected.title)}</b> (${selected.count} ข้อ)`;
      $("#createBtn").disabled = false;
    })
  );
}

$("#createBtn").onclick = async () => {
  $("#setupErr").textContent = "";
  try {
    session = await api("/api/host/create", {
      category: selected.id,
      shuffleQuestions: $("#optShuffleQ").checked,
      shuffleChoices: $("#optShuffleC").checked,
      limit: parseInt($("#optLimit").value) || 0,
    });
    store("qa-host", session);
    startPolling();
  } catch (e) {
    $("#setupErr").textContent = e.message;
  }
};

// ---------------------------------------------------------------- polling
function startPolling() {
  clearInterval(pollTimer);
  poll();
  pollTimer = setInterval(poll, 700);
}

async function poll() {
  try {
    const st = await api("/api/host/state", session);
    render(st);
  } catch (e) {
    if (/not found|Not the host/.test(e.message)) resetToSetup();
  }
}

async function act(action, extra = {}) {
  try {
    render(await api("/api/host/action", { ...session, action, ...extra }));
    return true;
  } catch (e) {
    $("#lobbyErr").textContent = e.message;
    return false;
  }
}

function resetToSetup() {
  clearInterval(pollTimer);
  store("qa-host", null);
  session = null;
  shownKey = "";
  show("setup");
  loadCategories();
}

// ---------------------------------------------------------------- rendering
function render(st) {
  state = st;
  const key = `${st.phase}:${st.qIndex}`;
  const fresh = key !== shownKey;
  shownKey = key;

  if (st.phase === "lobby") return renderLobby(st, fresh);
  if (st.phase === "question" || st.phase === "reveal") return renderQuestion(st, fresh);
  if (st.phase === "leaderboard") return fresh && renderLeaderboard(st);
  if (st.phase === "final") return fresh && renderFinal(st);
}

let lanUrl = location.origin;
function renderLobby(st, fresh) {
  show("lobby");
  if (fresh) {
    $("#pin").textContent = st.pin;
    $("#lobbyTitle").textContent = st.title;
    const url = `${lanUrl}/play`;
    $("#joinUrl").textContent = url.replace(/^https?:\/\//, "");
    $("#qr").innerHTML = "";
    if (window.QRCode) new QRCode($("#qr"), { text: `${url}?pin=${st.pin}`, width: 200, height: 200 });
    else $("#qr").classList.add("hidden");
  }
  const ids = st.players.map((p) => p.id).join();
  if ($("#players").dataset.ids !== ids) {
    $("#players").dataset.ids = ids;
    $("#players").innerHTML = st.players
      .map((p) => `<span class="player-chip" data-id="${p.id}" title="Remove">${esc(p.name)}</span>`)
      .join("") || `<span class="light-muted thai">รอนักเรียนเข้าร่วม…</span>`;
    document.querySelectorAll(".player-chip").forEach((el) =>
      el.addEventListener("click", () => act("kick", { playerId: el.dataset.id }))
    );
  }
  $("#playerCount").textContent = st.players.length;
}

function renderQuestion(st, fresh) {
  show("question");
  const q = st.question;
  const reveal = st.phase === "reveal";
  if (fresh) {
    $("#qCounter").textContent = `Question ${st.qIndex + 1} / ${st.total}`;
    $("#qTitle").textContent = st.title;
    $("#qText").textContent = q.question;
    $("#qImage").classList.toggle("hidden", !q.image);
    if (q.image) $("#qImage").src = q.image;
    $("#qPicture").classList.toggle("hidden", !q.picture);
    $("#qPicture").textContent = q.picture || "";
    $("#hostAnswers").innerHTML = q.choices
      .map((c, i) => `<div class="answer c${i}"><span class="letter">${LETTERS[i]}</span><span>${esc(c)}</span><span class="count hidden"></span></div>`)
      .join("");
    $("#explain").classList.add("hidden");
    $("#skipBtn").classList.toggle("hidden", reveal);
    $("#nextBtn").classList.toggle("hidden", !reveal);
    $("#nextBtn").textContent = st.qIndex >= st.total - 1 ? "Final results 🏆" : "Next ▶";
    if (!reveal && st.autoSpeak) speak();
  }
  $("#answeredCount").textContent = st.answered;
  if (!reveal) {
    deadline = performance.now() + st.remaining * 1000;
    return;
  }
  // reveal: highlight the correct answer and show how many chose each option
  deadline = 0;
  $("#timer").textContent = "✓";
  $("#timer").classList.remove("low");
  document.querySelectorAll("#hostAnswers .answer").forEach((el, i) => {
    el.classList.toggle("right", i === q.answer);
    el.classList.toggle("dim", i !== q.answer);
    const c = el.querySelector(".count");
    c.textContent = st.counts[i];
    c.classList.remove("hidden");
  });
  if (q.explain) {
    $("#explain").innerHTML = `💡 <span class="thai">${esc(q.explain)}</span>`;
    $("#explain").classList.remove("hidden");
  }
}

function renderLeaderboard(st) {
  show("leaderboard");
  $("#board").innerHTML = st.leaderboard.slice(0, 5).map((p, i) => `
    <div class="row" style="animation-delay:${i * 0.08}s">
      <span class="pos">${i + 1}</span><span class="nm">${esc(p.name)}</span>
      ${p.gain ? `<span class="gain">+${p.gain}</span>` : ""}<span>${p.score.toLocaleString()}</span>
    </div>`).join("");
}

function renderFinal(st) {
  show("final");
  $("#finalTitle").textContent = `🎉 ${st.title}`;
  const lb = st.leaderboard;
  const step = (p, cls, medal) => p
    ? `<div class="step ${cls}"><div class="medal">${medal}</div><div class="who">${esc(p.name)}</div><div>${p.score.toLocaleString()}</div></div>`
    : "";
  $("#podium").innerHTML = step(lb[1], "s2", "🥈") + step(lb[0], "s1", "🥇") + step(lb[2], "s3", "🥉");
  $("#finalBoard").innerHTML = lb.slice(3).map((p, i) => `
    <div class="row"><span class="pos">${i + 4}</span><span class="nm">${esc(p.name)}</span>
    <span class="muted" style="font-size:1rem">${p.correct}/${st.total} correct</span><span>${p.score.toLocaleString()}</span></div>`).join("");
}

// ---------------------------------------------------------------- timer & speech
function tickTimer() {
  if (deadline) {
    const s = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    $("#timer").textContent = s;
    $("#timer").classList.toggle("low", s <= 5);
  }
  requestAnimationFrame(tickTimer);
}
requestAnimationFrame(tickTimer);

function speak() {
  if (!state || !state.question || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(state.speak || state.question.question);
  u.lang = "en-US";
  u.rate = 0.85;
  speechSynthesis.speak(u);
}

// ---------------------------------------------------------------- buttons
$("#startBtn").onclick = () => { $("#lobbyErr").textContent = ""; act("start"); };
$("#skipBtn").onclick = () => act("skip");
$("#nextBtn").onclick = () => act("next");
$("#nextQBtn").onclick = () => act("next");
$("#endBtn").onclick = () => confirm("End the game now?") && act("end");
$("#speakBtn").onclick = speak;
$("#newGameBtn").onclick = resetToSetup;
$("#csvBtn").onclick = () => {
  const rows = [["Rank", "Name", "Score", "Correct", "Total"]].concat(
    state.leaderboard.map((p, i) => [i + 1, p.name, p.score, p.correct, state.total])
  );
  const csv = "﻿" + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `${state.title} results.csv`;
  a.click();
};

// ---------------------------------------------------------------- boot
// On this computer, show the Wi-Fi address; on a hosted website, show the site's own address.
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
(isLocal ? api("/api/info").then((i) => (lanUrl = i.lanUrl)) : Promise.resolve()).catch(() => {}).finally(() => {
  if (session) startPolling();
  else { show("setup"); loadCategories(); }
});
