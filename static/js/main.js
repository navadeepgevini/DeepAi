/* ═══════════════════════════════════════════════════════
   NexusAI — main.js
   Handles: sidebar, SSE streaming, markdown, code blocks
═══════════════════════════════════════════════════════ */

// ── State ──────────────────────────────────────────────
let currentConvId = null;
let abortController = null;
let isStreaming = false;

// ── Marked.js config ───────────────────────────────────
marked.setOptions({
    breaks: true,
    gfm: true,
    highlight: null, // we handle highlighting manually
});

// Override renderer to add custom code blocks
const renderer = new marked.Renderer();
renderer.code = function (code, lang) {
    const language = lang || 'plaintext';
    const escapedCode = code.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const uid = 'cb_' + Math.random().toString(36).slice(2, 8);
    return `
    <div class="code-block-wrap">
      <div class="code-header">
        <span class="code-lang">${language}</span>
        <button class="copy-btn" id="${uid}" onclick="copyCode('${uid}', this)">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          Copy
        </button>
      </div>
      <pre><code id="${uid}_code" class="language-${language}">${escapedCode}</code></pre>
    </div>`;
};
marked.use({ renderer });

// ── Sidebar ─────────────────────────────────────────────
document.getElementById('toggleSidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
    document.getElementById('openSidebarBtn').classList.toggle('hidden');
});
function openSidebar() {
    document.getElementById('sidebar').classList.remove('collapsed');
    document.getElementById('openSidebarBtn').classList.add('hidden');
}

// New Chat button
document.getElementById('newChatBtn').addEventListener('click', async () => {
    const res = await fetch('/api/conversations', { method: 'POST' });
    const data = await res.json();
    currentConvId = data.id;

    // Clear UI
    clearMessages();
    document.getElementById('chatTitle').textContent = 'New Chat';

    // Add to sidebar list
    addConvToSidebar(data.id, 'New Chat');
    setActiveConv(data.id);
});

function addConvToSidebar(id, title) {
    const list = document.getElementById('conversationList');
    const emptyEl = list.querySelector('.sidebar-empty');
    if (emptyEl) emptyEl.remove();

    const item = document.createElement('div');
    item.className = 'conv-item active';
    item.dataset.id = id;
    item.onclick = () => loadConversation(id, item);
    item.innerHTML = `
    <svg class="conv-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
    </svg>
    <span class="conv-title">${escapeHtml(title)}</span>
    <button class="conv-delete" onclick="deleteConversation(event, ${id})" title="Delete">
      <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>
      </svg>
    </button>`;
    list.prepend(item);
}

function setActiveConv(id) {
    document.querySelectorAll('.conv-item').forEach(el => el.classList.remove('active'));
    const target = document.querySelector(`.conv-item[data-id="${id}"]`);
    if (target) target.classList.add('active');
}

async function loadConversation(id, el) {
    if (isStreaming) return;
    currentConvId = id;
    setActiveConv(id);

    const res = await fetch(`/api/conversations/${id}/messages`);
    const data = await res.json();

    clearMessages();
    document.getElementById('chatTitle').textContent = data.title;

    data.messages.forEach(m => {
        appendMessage(m.role, m.content, false);
    });
    scrollToBottom();
}

async function deleteConversation(event, id) {
    event.stopPropagation();
    await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
    const item = document.querySelector(`.conv-item[data-id="${id}"]`);
    if (item) item.remove();

    if (currentConvId === id) {
        currentConvId = null;
        clearMessages();
        document.getElementById('chatTitle').textContent = 'New Chat';
    }

    const list = document.getElementById('conversationList');
    if (!list.querySelector('.conv-item')) {
        list.innerHTML = '<p class="sidebar-empty">No conversations yet.<br/>Start a new chat!</p>';
    }
}

// ── Message Rendering ───────────────────────────────────
function clearMessages() {
    const messages = document.getElementById('messages');
    messages.innerHTML = `
    <div class="welcome-state" id="welcomeState">
      <div class="welcome-icon">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/>
          <path d="M8 12h.01M12 12h.01M16 12h.01" stroke-linecap="round" stroke-width="2"/>
        </svg>
      </div>
      <h2>How can I help you today?</h2>
      <p>Powered by Llama 3.1 70B via Groq — ultra-fast inference</p>
      <div class="suggestion-chips">
        <button class="chip" onclick="sendChip(this)">Explain quantum computing</button>
        <button class="chip" onclick="sendChip(this)">Write a Python web scraper</button>
        <button class="chip" onclick="sendChip(this)">Debug my JavaScript code</button>
        <button class="chip" onclick="sendChip(this)">Summarize a complex topic</button>
      </div>
    </div>`;
}

function appendMessage(role, content, animate = true) {
    const welcome = document.getElementById('welcomeState');
    if (welcome) welcome.remove();

    const messages = document.getElementById('messages');
    const div = document.createElement('div');
    div.className = `message ${role}`;

    const avatarHtml = role === 'user'
        ? `<div class="msg-avatar">U</div>`
        : `<div class="msg-avatar">✦</div>`;

    const bubbleContent = role === 'assistant'
        ? `<div class="md-content">${marked.parse(content)}</div>`
        : `<span>${escapeHtml(content)}</span>`;

    div.innerHTML = `
    ${avatarHtml}
    <div class="msg-bubble">${bubbleContent}</div>`;

    if (!animate) div.style.animation = 'none';
    messages.appendChild(div);

    // Syntax-highlight code blocks
    div.querySelectorAll('pre code').forEach(block => hljs.highlightElement(block));
    return div;
}

function appendTypingIndicator() {
    const welcome = document.getElementById('welcomeState');
    if (welcome) welcome.remove();

    const messages = document.getElementById('messages');
    const div = document.createElement('div');
    div.className = 'message assistant';
    div.id = 'typingIndicator';
    div.innerHTML = `
    <div class="msg-avatar">✦</div>
    <div class="msg-bubble">
      <div class="typing-indicator">
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
      </div>
    </div>`;
    messages.appendChild(div);
    scrollToBottom();
    return div;
}

function copyCode(uid, btn) {
    const code = document.getElementById(uid + '_code');
    if (!code) return;
    navigator.clipboard.writeText(code.innerText).then(() => {
        btn.classList.add('copied');
        btn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polyline points="20 6 9 17 4 12"/>
      </svg> Copied!`;
        setTimeout(() => {
            btn.classList.remove('copied');
            btn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        </svg> Copy`;
        }, 2000);
    });
}

function scrollToBottom() {
    const wrap = document.getElementById('messagesWrap');
    wrap.scrollTo({ top: wrap.scrollHeight, behavior: 'smooth' });
}

function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── Sending / Streaming ─────────────────────────────────
function sendChip(btn) {
    document.getElementById('userInput').value = btn.textContent;
    sendMessage();
}

function handleKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
}

function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 180) + 'px';
}

async function sendMessage() {
    if (isStreaming) return;
    const input = document.getElementById('userInput');
    const text = input.value.trim();
    if (!text) return;

    input.value = '';
    input.style.height = 'auto';

    // Append user message immediately
    appendMessage('user', text);
    scrollToBottom();

    // Show typing indicator
    const typingEl = appendTypingIndicator();

    // Toggle buttons
    setStreaming(true);

    abortController = new AbortController();
    let assistantEl = null;
    let fullContent = '';

    try {
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: text, conversation_id: currentConvId }),
            signal: abortController.signal,
        });

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop(); // keep incomplete last line

            for (const line of lines) {
                if (!line.startsWith('data: ')) continue;
                const raw = line.slice(6).trim();
                if (!raw) continue;

                let event;
                try { event = JSON.parse(raw); } catch { continue; }

                if (event.type === 'meta') {
                    currentConvId = event.conversation_id;
                    document.getElementById('chatTitle').textContent = event.title;
                    // Update sidebar title
                    const convTitleEl = document.querySelector(`.conv-item[data-id="${currentConvId}"] .conv-title`);
                    if (convTitleEl) convTitleEl.textContent = event.title;
                    else addConvToSidebar(currentConvId, event.title);
                    setActiveConv(currentConvId);
                }

                if (event.type === 'token') {
                    // Replace indicator with real bubble on first token
                    if (!assistantEl) {
                        typingEl.remove();
                        assistantEl = appendMessage('assistant', '', true);
                    }
                    fullContent += event.content;
                    const bubble = assistantEl.querySelector('.msg-bubble');
                    bubble.innerHTML = `<div class="md-content">${marked.parse(fullContent)}</div>`;
                    bubble.querySelectorAll('pre code').forEach(b => hljs.highlightElement(b));
                    scrollToBottom();
                }

                if (event.type === 'done' || event.type === 'error') {
                    if (event.type === 'error') {
                        console.error('AI error:', event.content);
                        if (!assistantEl) typingEl.remove();
                    }
                    break;
                }
            }
        }
    } catch (err) {
        if (err.name !== 'AbortError') console.error(err);
        if (!assistantEl) typingEl.remove();
    }

    setStreaming(false);
    scrollToBottom();
}

function stopGeneration() {
    if (abortController) abortController.abort();
    setStreaming(false);
}

function setStreaming(state) {
    isStreaming = state;
    document.getElementById('sendBtn').classList.toggle('hidden', state);
    document.getElementById('stopBtn').classList.toggle('hidden', !state);
    document.getElementById('userInput').disabled = state;
}

// ── Logout ─────────────────────────────────────────────
const logoutBtn = document.querySelector('.logout-btn');
if (logoutBtn) {
    logoutBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        try { await firebase.auth().signOut(); } catch (_) { }
        await fetch('/api/logout', { method: 'POST' });
        window.location.href = '/login';
    });
}

// ── Init: load first conversation if exists ─────────────
window.addEventListener('DOMContentLoaded', () => {
    const firstConv = document.querySelector('.conv-item');
    if (firstConv) {
        const id = firstConv.dataset.id;   // Firestore document ID (string)
        loadConversation(id, firstConv);
    }
});
