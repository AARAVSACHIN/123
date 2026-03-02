/**
 * PhantomLink - P2P Private Chat
 * Core Application Logic with E2EE & File Transfer
 */

// --- Constants & Config ---
const CONFIG = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ]
};

const CHUNK_SIZE = 16384; // 16KB for file chunks

// --- Encryption Helper ---
const CryptoManager = {
    async deriveKey(password, salt) {
        const encoder = new TextEncoder();
        const baseKey = await crypto.subtle.importKey(
            'raw',
            encoder.encode(password),
            'PBKDF2',
            false,
            ['deriveKey']
        );
        return crypto.subtle.deriveKey(
            {
                name: 'PBKDF2',
                salt: encoder.encode(salt || 'phantom-salt'),
                iterations: 100000,
                hash: 'SHA-256'
            },
            baseKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
        );
    },

    async encrypt(text, key) {
        const encoder = new TextEncoder();
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            key,
            encoder.encode(text)
        );
        return {
            cipher: btoa(String.fromCharCode(...new Uint8Array(encrypted))),
            iv: btoa(String.fromCharCode(...iv))
        };
    },

    async decrypt(data, key) {
        const decoder = new TextDecoder();
        const cipher = new Uint8Array(atob(data.cipher).split('').map(c => c.charCodeAt(0)));
        const iv = new Uint8Array(atob(data.iv).split('').map(c => c.charCodeAt(0)));
        try {
            const decrypted = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv },
                key,
                cipher
            );
            return decoder.decode(decrypted);
        } catch (e) {
            return "[Decryption Failed: Incorrect Password]";
        }
    }
};

// --- State Management ---
const state = {
    pc: null,
    dataChannel: null,
    isConnected: false,
    peerNickname: 'Peer',
    myNickname: 'Me',
    isTyping: false,
    typingTimeout: null,
    encryptionKey: null,
    
    // File transfer state
    receivingFile: {
        meta: null,
        chunks: [],
        receivedSize: 0
    }
};

// --- DOM Elements ---
const elements = {
    app: document.getElementById('app'),
    connectionStatus: document.getElementById('connection-status'),
    peerIdDisplay: document.getElementById('peer-id-display'),
    peerNicknameEl: document.getElementById('peer-nickname'),
    setupScreen: document.getElementById('setup-screen'),
    signalingModal: document.getElementById('signaling-modal'),
    chatScreen: document.getElementById('chat-screen'),
    messagesContainer: document.getElementById('messages-container'),
    messageInput: document.getElementById('message-input'),
    sendBtn: document.getElementById('send-btn'),
    fileInput: document.getElementById('file-input'),
    typingIndicator: document.getElementById('typing-indicator'),
    notifSound: document.getElementById('notif-sound'),
    nicknameInput: document.getElementById('nickname-input'),
    passwordInput: document.getElementById('password-input'),
    securityBadge: document.getElementById('security-badge'),
    
    // Signaling Modal Elements
    modalTitle: document.getElementById('modal-title'),
    closeModalBtn: document.getElementById('close-modal-btn'),
    offerView: document.getElementById('offer-view'),
    joinView: document.getElementById('join-view'),
    offerCode: document.getElementById('offer-code'),
    copyOfferBtn: document.getElementById('copy-offer-btn'),
    offerQrCanvas: document.getElementById('offer-qr-canvas'),
    answerInput: document.getElementById('answer-input'),
    submitAnswerBtn: document.getElementById('submit-answer-btn'),
    joinOfferInput: document.getElementById('join-offer-input'),
    generateAnswerBtn: document.getElementById('generate-answer-btn'),
    answerReadyView: document.getElementById('answer-ready-view'),
    answerCode: document.getElementById('answer-code'),
    copyAnswerBtn: document.getElementById('copy-answer-btn'),
    answerQrCanvas: document.getElementById('answer-qr-canvas'),
    
    // Buttons
    createRoomBtn: document.getElementById('create-room-btn'),
    joinRoomBtn: document.getElementById('join-room-btn'),
};

// --- WebRTC Core ---

function initPeerConnection() {
    state.pc = new RTCPeerConnection(CONFIG);
    
    state.pc.onicecandidate = (event) => {
        if (!event.candidate) {
            updateSdpDisplay();
        }
    };

    state.pc.onconnectionstatechange = () => {
        updateConnectionStatus(state.pc.connectionState);
    };

    state.pc.ondatachannel = (event) => {
        setupDataChannel(event.channel);
    };
}

function setupDataChannel(channel) {
    state.dataChannel = channel;
    state.dataChannel.binaryType = 'arraybuffer';
    
    state.dataChannel.onopen = () => {
        onConnectionEstablished();
        // Send nickname as first message
        sendSystemPacket('nickname', state.myNickname);
    };

    state.dataChannel.onmessage = (event) => {
        handleIncomingData(event.data);
    };

    state.dataChannel.onclose = () => {
        updateConnectionStatus('disconnected');
    };
}

// --- Signaling Logic ---

async function createOffer() {
    const nick = elements.nicknameInput.value.trim();
    if (nick) state.myNickname = nick;
    
    const pass = elements.passwordInput.value.trim();
    if (pass) {
        state.encryptionKey = await CryptoManager.deriveKey(pass);
        elements.securityBadge.classList.add('text-emerald-500');
    }

    initPeerConnection();
    state.dataChannel = state.pc.createDataChannel('chat', { negotiated: false });
    setupDataChannel(state.dataChannel);

    const offer = await state.pc.createOffer();
    await state.pc.setLocalDescription(offer);
    
    elements.offerCode.value = "Gathering ICE candidates... Please wait.";
    elements.modalTitle.innerText = "Create Room";
    showModal('offer');
}

async function handleJoinOffer() {
    const offerSdp = elements.joinOfferInput.value.trim();
    if (!offerSdp) return;

    const nick = elements.nicknameInput.value.trim();
    if (nick) state.myNickname = nick;
    
    const pass = elements.passwordInput.value.trim();
    if (pass) {
        state.encryptionKey = await CryptoManager.deriveKey(pass);
        elements.securityBadge.classList.add('text-emerald-500');
    }

    try {
        const offer = JSON.parse(atob(offerSdp));
        initPeerConnection();
        await state.pc.setRemoteDescription(new RTCSessionDescription(offer));
        
        const answer = await state.pc.createAnswer();
        await state.pc.setLocalDescription(answer);
        
        elements.modalTitle.innerText = "Join Room";
        elements.generateAnswerBtn.disabled = true;
        elements.generateAnswerBtn.innerText = "Gathering ICE...";
        
    } catch (err) {
        alert("Invalid offer code!");
        console.error(err);
    }
}

async function submitAnswer() {
    const answerSdp = elements.answerInput.value.trim();
    if (!answerSdp) return;

    try {
        const answer = JSON.parse(atob(answerSdp));
        await state.pc.setRemoteDescription(new RTCSessionDescription(answer));
        elements.submitAnswerBtn.disabled = true;
        elements.submitAnswerBtn.innerText = "Connecting...";
    } catch (err) {
        alert("Invalid answer code!");
        console.error(err);
    }
}

function updateSdpDisplay() {
    const sdp = btoa(JSON.stringify(state.pc.localDescription));
    
    if (state.pc.localDescription.type === 'offer') {
        elements.offerCode.value = sdp;
        generateQR(sdp, elements.offerQrCanvas);
    } else {
        elements.answerCode.value = sdp;
        elements.answerReadyView.classList.remove('hidden');
        elements.generateAnswerBtn.classList.add('hidden');
        generateQR(sdp, elements.answerQrCanvas);
    }
}

// --- Data Handling ---

async function handleIncomingData(data) {
    if (typeof data === 'string') {
        const packet = JSON.parse(data);
        
        switch (packet.type) {
            case 'text':
                let content = packet.content;
                if (state.encryptionKey && typeof content === 'object') {
                    content = await CryptoManager.decrypt(content, state.encryptionKey);
                }
                addMessage(content, 'peer', packet.timestamp);
                playNotif();
                break;
            case 'typing':
                showTyping(packet.isTyping);
                break;
            case 'nickname':
                state.peerNickname = packet.content;
                elements.peerNicknameEl.innerText = state.peerNickname;
                break;
            case 'file-meta':
                handleFileMeta(packet.content);
                break;
        }
    } else {
        // Binary data (file chunk)
        handleFileChunk(data);
    }
}

function sendSystemPacket(type, content) {
    if (!state.dataChannel || state.dataChannel.readyState !== 'open') return;
    state.dataChannel.send(JSON.stringify({ type, content }));
}

async function sendMessage() {
    const text = elements.messageInput.value.trim();
    if (!text || !state.dataChannel || state.dataChannel.readyState !== 'open') return;

    let content = text;
    if (state.encryptionKey) {
        content = await CryptoManager.encrypt(text, state.encryptionKey);
    }

    const packet = {
        type: 'text',
        content: content,
        timestamp: new Date().toISOString()
    };

    state.dataChannel.send(JSON.stringify(packet));
    addMessage(text, 'mine');
    elements.messageInput.value = '';
    elements.messageInput.style.height = 'auto';
    sendTypingStatus(false);
}

function sendTypingStatus(isTyping) {
    sendSystemPacket('typing', isTyping);
}

// --- File Transfer Logic ---

async function sendFile(file) {
    if (!state.dataChannel || state.dataChannel.readyState !== 'open') return;

    const meta = {
        name: file.name,
        size: file.size,
        type: file.type
    };

    sendSystemPacket('file-meta', meta);
    const msgId = `send-${Date.now()}`;
    addSystemMessage(`Sending: ${file.name}...`, msgId);
    const progressEl = createProgressBar(msgId);

    const buffer = await file.arrayBuffer();
    let sent = 0;
    
    for (let i = 0; i < buffer.byteLength; i += CHUNK_SIZE) {
        const chunk = buffer.slice(i, i + CHUNK_SIZE);
        state.dataChannel.send(chunk);
        sent += chunk.byteLength;
        const pct = Math.floor((sent / file.size) * 100);
        progressEl.style.width = `${pct}%`;
    }
    
    addSystemMessage(`File sent: ${file.name}`);
    // Show preview if it's an image
    if (file.type.startsWith('image/')) {
        const url = URL.createObjectURL(file);
        const img = document.createElement('img');
        img.src = url;
        img.className = 'file-preview';
        elements.messagesContainer.lastChild.appendChild(img);
    }
}

function handleFileMeta(meta) {
    const msgId = `recv-${Date.now()}`;
    state.receivingFile = {
        meta: meta,
        chunks: [],
        receivedSize: 0,
        msgId: msgId
    };
    addSystemMessage(`Receiving: ${meta.name}...`, msgId);
    createProgressBar(msgId);
}

function handleFileChunk(chunk) {
    state.receivingFile.chunks.push(chunk);
    state.receivingFile.receivedSize += chunk.byteLength;

    const pct = Math.floor((state.receivingFile.receivedSize / state.receivingFile.meta.size) * 100);
    const progressEl = document.querySelector(`#${state.receivingFile.msgId} .progress-bar`);
    if (progressEl) progressEl.style.width = `${pct}%`;

    if (state.receivingFile.receivedSize >= state.receivingFile.meta.size) {
        // File complete
        const blob = new Blob(state.receivingFile.chunks, { type: state.receivingFile.meta.type });
        const url = URL.createObjectURL(blob);
        
        addSystemMessage(`File received: ${state.receivingFile.meta.name}`);
        
        // Show preview if it's an image
        if (state.receivingFile.meta.type.startsWith('image/')) {
            const img = document.createElement('img');
            img.src = url;
            img.className = 'file-preview';
            elements.messagesContainer.lastChild.appendChild(img);
        }

        const link = document.createElement('a');
        link.href = url;
        link.download = state.receivingFile.meta.name;
        link.className = 'text-indigo-400 underline block mt-2 text-xs font-bold';
        link.innerText = `Download ${state.receivingFile.meta.name}`;
        elements.messagesContainer.lastChild.appendChild(link);
        
        // Reset
        state.receivingFile = { meta: null, chunks: [], receivedSize: 0 };
        playNotif();
    }
}

function createProgressBar(id) {
    const parent = elements.messagesContainer.lastChild;
    parent.id = id;
    const barContainer = document.createElement('div');
    barContainer.className = 'w-full h-1 bg-white/10 rounded-full mt-2 overflow-hidden';
    const bar = document.createElement('div');
    bar.className = 'progress-bar w-0';
    barContainer.appendChild(bar);
    parent.appendChild(barContainer);
    return bar;
}

// --- UI Logic ---

function showModal(view) {
    elements.signalingModal.classList.remove('hidden');
    if (view === 'offer') {
        elements.offerView.classList.remove('hidden');
        elements.joinView.classList.add('hidden');
    } else {
        elements.joinView.classList.remove('hidden');
        elements.offerView.classList.add('hidden');
    }
}

function closeModal() {
    elements.signalingModal.classList.add('hidden');
}

function updateConnectionStatus(status) {
    elements.connectionStatus.innerText = status.charAt(0).toUpperCase() + status.slice(1);
    
    if (status === 'connected') {
        elements.connectionStatus.classList.remove('text-gray-400', 'text-red-400');
        elements.connectionStatus.classList.add('text-emerald-400');
    } else if (status === 'disconnected' || status === 'failed') {
        elements.connectionStatus.classList.add('text-red-400');
        addSystemMessage('Connection lost. Reloading in 3 seconds...');
        setTimeout(() => location.reload(), 3000);
    }
}

function onConnectionEstablished() {
    elements.signalingModal.classList.add('hidden');
    elements.setupScreen.classList.add('hidden');
    elements.chatScreen.classList.remove('hidden');
    elements.peerIdDisplay.classList.remove('hidden');
    updateConnectionStatus('connected');
    addSystemMessage('Secure P2P connection established.');
}

function addMessage(text, side, timestamp = new Date().toISOString()) {
    const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const div = document.createElement('div');
    div.className = side === 'mine' ? 'msg-mine' : 'msg-peer';
    div.innerHTML = `
        <div class="text-sm break-words">${escapeHtml(text)}</div>
        <div class="text-[10px] opacity-50 mt-1 text-right">${time}</div>
    `;
    elements.messagesContainer.appendChild(div);
    elements.messagesContainer.scrollTop = elements.messagesContainer.scrollHeight;
}

function addSystemMessage(text, id = null) {
    const div = document.createElement('div');
    div.className = 'msg-system';
    div.innerText = text;
    if (id) div.id = id;
    elements.messagesContainer.appendChild(div);
    elements.messagesContainer.scrollTop = elements.messagesContainer.scrollHeight;
}

function showTyping(isTyping) {
    if (isTyping) {
        elements.typingIndicator.classList.remove('hidden');
        elements.typingIndicator.querySelector('#typing-name').innerText = state.peerNickname;
    } else {
        elements.typingIndicator.classList.add('hidden');
    }
}

function generateQR(text, canvas) {
    QRCode.toCanvas(canvas, text, {
        width: 128,
        margin: 2,
        color: {
            dark: '#000000',
            light: '#ffffff'
        }
    }, (error) => {
        if (error) console.error(error);
    });
}

function playNotif() {
    elements.notifSound.play().catch(() => {});
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// --- Event Listeners ---

elements.createRoomBtn.onclick = createOffer;
elements.joinRoomBtn.onclick = () => showModal('join');
elements.closeModalBtn.onclick = closeModal;

elements.copyOfferBtn.onclick = () => {
    navigator.clipboard.writeText(elements.offerCode.value);
    elements.copyOfferBtn.innerText = 'Copied!';
    setTimeout(() => elements.copyOfferBtn.innerText = 'Copy Code', 2000);
};

const inviteBtn = document.getElementById('copy-invite-link-btn');
if (inviteBtn) inviteBtn.onclick = copyInviteLink;

elements.copyAnswerBtn.onclick = () => {
    navigator.clipboard.writeText(elements.answerCode.value);
    elements.copyAnswerBtn.innerText = 'Copied!';
    setTimeout(() => elements.copyAnswerBtn.innerText = 'Copy', 2000);
};

elements.generateAnswerBtn.onclick = handleJoinOffer;
elements.submitAnswerBtn.onclick = submitAnswer;

elements.sendBtn.onclick = sendMessage;

elements.fileInput.onchange = (e) => {
    const file = e.target.files[0];
    if (file) {
        sendFile(file);
        e.target.value = ''; // Reset
    }
};

elements.messageInput.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
};

elements.messageInput.oninput = () => {
    // Auto-resize
    elements.messageInput.style.height = 'auto';
    elements.messageInput.style.height = elements.messageInput.scrollHeight + 'px';
    
    // Typing status
    if (!state.isTyping) {
        state.isTyping = true;
        sendTypingStatus(true);
    }
    
    clearTimeout(state.typingTimeout);
    state.typingTimeout = setTimeout(() => {
        state.isTyping = false;
        sendTypingStatus(false);
    }, 2000);
};

// Initial Animation & Hash Check
window.onload = async () => {
    elements.app.style.opacity = '1';
    elements.app.style.transform = 'scale(1) translateY(0)';

    // Check for offer in URL hash
    const hash = window.location.hash;
    if (hash && hash.startsWith('#offer=')) {
        const offerSdp = hash.substring(7);
        elements.joinOfferInput.value = offerSdp;
        showModal('join');
        addSystemMessage("Found offer in URL. Click 'Generate Answer' to connect.");
    }
};

function copyInviteLink() {
    if (!elements.offerCode.value || elements.offerCode.value.includes('Gathering')) return;
    const url = new URL(window.location.href);
    url.hash = `offer=${elements.offerCode.value}`;
    navigator.clipboard.writeText(url.toString());
    
    const btn = document.getElementById('copy-invite-link-btn');
    if (btn) {
        btn.innerText = 'Link Copied!';
        setTimeout(() => btn.innerText = 'Copy Invite Link', 2000);
    }
}
