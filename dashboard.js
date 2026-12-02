const TOKEN_KEY = "df_dashboard_token";

function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

function saveToken() {
  const t = document.getElementById("token-input").value.trim();
  localStorage.setItem(TOKEN_KEY, t);
  load();
}

function esc(s) {
  return (s || "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

async function load() {
  const token = getToken();
  const status = document.getElementById("status-line");
  const list = document.getElementById("reply-list");

  try {

    //Sent pitches
    const pitchRes = await fetch("/api/pitches-count");
    const pitchesRes = await fetch("/api/pitches");

    const pitchData = await pitchRes.json();
    const pitches = await pitchesRes.json();

    console.log("Pitches:", pitches);

    document.getElementById("today-count").textContent =
      pitchData.today;

    document.getElementById("alltime-count").textContent =
      pitchData.allTime;

    document.getElementById("remaining-count").textContent =
      pitchData.remaining;

    const pitchList = document.getElementById("pitch-list");

    pitchList.innerHTML = pitches.map(p => `
      <div class="reply-card">
        <div class="from">${esc(p.company || "Unknown")}</div>
        <div class="meta">
          ${esc(p.email || "")} ·
          ${new Date(p.sentAt).toLocaleString()}
        </div>
        <div class="subject">${esc(p.subject || "")}</div>
        <div class="body">
          Item: ${esc(p.item || "")}
        </div>
      </div>
    `).join("");

    //Replies
    if (!token) {
      status.textContent = "Replies require a dashboard token.";
      list.innerHTML = "";
      return;
    }

    const res = await fetch("/api/replies", {
      headers: {
        "x-dashboard-token": token
      }
    });

    if (res.status === 401) {
      status.textContent = "Invalid dashboard token.";
      list.innerHTML = "";
      return;
    }

    const replies = await res.json();

    document.getElementById("reply-count").textContent =
      replies.length;

    if (!replies.length) {
      list.innerHTML = "";
      status.textContent = "No replies yet.";
    } else {
      status.textContent =
        "Last updated " + new Date().toLocaleTimeString();

      list.innerHTML = replies.map((r, i) => `
        <div class="reply-card">
          <div class="from">
            <i class="fa-solid fa-user"></i>
            ${esc(r.from)}
          </div>
          <div class="meta">
            ${new Date(r.date).toLocaleString()}
          </div>
          <div class="subject">
            ${esc(r.subject)}
          </div>
          <div class="body" id="body-${i}">
            ${esc(r.text || "(no text content)")}
          </div>
        </div>
      `).join("");
    }

  } catch (err) {
    console.error(err);
    status.textContent =
      "Could not reach the server. Is it running?";
  }
}

function showHtml(i) {
  fetch("/api/replies", { headers: { "x-dashboard-token": getToken() } })
    .then(r => r.json())
    .then(replies => {
      const el = document.getElementById("body-" + i);
      if (el && replies[i] && replies[i].html) el.innerHTML = replies[i].html;
    });
}

function replyTo(from) {
  window.open("https://mail.google.com/mail/?view=cm&to=" + encodeURIComponent(from), "_blank");
}

// Restore token input on load
document.getElementById("token-input").value = getToken();

// Refresh every 20 seconds
setInterval(load, 20000);
load();
