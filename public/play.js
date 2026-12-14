// Player (student) screen.
const params = new URLSearchParams(location.search);
let me = store("qa-player"); // { pin, playerId, name }
let shownKey = "";
let deadline = 0;
let pollTimer = null;

if (params.get("pin")) $("#pinInput").value = params.get("pin");
if (me && params.get("pin") && params.get("pin") !== me.pin) me = null;

$("#joinBtn").onclick = async () => {
  $("#joinErr").textContent = "";
  const pin = $("#pinInput").value.trim();
  const name = $("#nameInput").value.trim();
  if (!/^\d{6}$/.test(pin)) return ($("#joinErr").textContent = "Game PIN has 6 digits");
  try {
    const { playerId } = await api("/api/join", { pin, name });
    me = { pin, playerId, name };
    store("qa-player", me);
    startPolling();
  } catch (e) {
    $("#joinErr").textContent = e.message;
  }
};
$("#nameInput").addEventListener("keydown", (e) => e.key === "Enter" && $("#joinBtn").click());
$("#pinInput").addEventListener("keydown", (e) => e.key === "Enter" && $("#nameInput").focus());

function startPolling() {
  clearInterval(pollTimer);
  poll();
  pollTimer = setInterval(poll, 700);
}

async function poll() {
  try {
    render(await api("/api/play/state", { pin: me.pin, playerId: me.playerId }));
  } catch (e) {
    leave("The game has ended or was not found.");
  }
}

function leave(msg) {
  clearInterval(pollTimer);
  store("qa-player", null);
  me = null;
  shownKey = "";
  show("join");
  $("#joinErr").textContent = msg || "";
}

function waitScreen(emoji, title, text, badge) {
  show("wait");
  $("#waitEmoji").textContent = emoji;
  $("#waitTitle").textContent = title;
  $("#waitText").textContent = text;
  $("#waitName").textContent = badge;
}

function render(st) {
  if (st.phase === "kicked") return leave("You were removed from the game.");
  const key = `${st.phase}:${st.qIndex}:${st.answered ? 1 : 0}`;
  if (st.phase === "question") deadline = performance.now() + st.remaining * 1000;
  if (key === shownKey) return;
  shownKey = key;

  if (st.phase === "lobby") return waitScreen("✅", "You're in!", "ดูชื่อของคุณบนจอ แล้วรอครูเริ่มเกม", st.name);

  if (st.phase === "question") {
    if (st.answered) return waitScreen("⏳", "Answer locked in!", "รอเพื่อน ๆ ตอบให้ครบ…", st.name);
    show("answer");
    $("#pCounter").textContent = `Q ${st.qIndex + 1}/${st.total}`;
    $("#pQuestion").textContent = st.question.question;
    $("#pPicture").classList.toggle("hidden", !st.question.picture);
    $("#pPicture").textContent = st.question.picture || "";
    $("#pImage").classList.toggle("hidden", !st.question.image);
    if (st.question.image) $("#pImage").src = st.question.image;
    const n = st.question.choices.length;
    $("#pAnswers").className = "answers" + (n === 4 ? " four" : "");
    $("#pAnswers").innerHTML = st.question.choices
      .map((c, i) => `<button class="answer c${i}" data-i="${i}"><span class="letter">${LETTERS[i]}</span><span>${esc(c)}</span></button>`)
      .join("");
    document.querySelectorAll("#pAnswers .answer").forEach((b) =>
      b.addEventListener("click", async () => {
        document.querySelectorAll("#pAnswers .answer").forEach((x) => (x.disabled = true));
        await api("/api/answer", { pin: me.pin, playerId: me.playerId, choice: +b.dataset.i }).catch(() => {});
        poll();
      })
    );
    return;
  }

  if (st.phase === "reveal") {
    const r = st.result;
    show("result");
    $("#resultBox").className = "result-screen center " + (r.correct ? "good" : "bad");
    $("#resEmoji").textContent = r.correct ? "🎉" : r.answered ? "😅" : "⌛";
    $("#resTitle").textContent = r.correct ? "Correct!" : r.answered ? "Not quite" : "Time's up";
    $("#resDetail").innerHTML = r.correct
      ? `+${r.points} points${r.streak > 1 ? ` · 🔥 streak ${r.streak}` : ""}`
      : `คำตอบที่ถูก: <b>${esc(r.answerText)}</b>`;
    $("#resScore").textContent = `#${st.rank} of ${st.playerCount} · ${st.score.toLocaleString()} pts`;
    return;
  }

  if (st.phase === "leaderboard") {
    const msg = st.rank === 1 ? "You're in the lead!" : `You're in place #${st.rank}`;
    return waitScreen(st.rank <= 3 ? "🏅" : "📊", msg, "ดูกระดานคะแนนบนจอ", `${st.score.toLocaleString()} pts`);
  }

  if (st.phase === "final") {
    const medal = ["🥇", "🥈", "🥉"][st.rank - 1] || "⭐";
    return waitScreen(medal, `You finished #${st.rank}!`, "เก่งมาก! Great job!", `${st.score.toLocaleString()} pts`);
  }
}

function tick() {
  if (deadline && !$("#answer").classList.contains("hidden")) {
    $("#pTimer").textContent = `⏱ ${Math.max(0, Math.ceil((deadline - performance.now()) / 1000))}`;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

if (me) startPolling();
else show("join");
