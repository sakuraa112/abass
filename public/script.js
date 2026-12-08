// Attendre que le DOM soit complètement chargé
document.addEventListener('DOMContentLoaded', function () {
    console.log('DOM chargé');

    // Récupère les éléments
    const userInput = document.getElementById('userInput');
    const sendBtn = document.getElementById('sendBtn');
    const stopBtn = document.getElementById('stopBtn');
    const logoutBtn = document.getElementById('logoutBtn');
    const newChatBtn = document.getElementById('newChatBtn');
    const collapseSidebarBtn = document.getElementById('collapseSidebarBtn');
    const toggleSidebarBtn = document.getElementById('toggleSidebarBtn');
    const chatBox = document.getElementById('chatBox');
    const welcomeState = document.getElementById('welcomeState');
    const chatContainer = document.querySelector('.chat-container');
    const themeToggle = document.getElementById('themeToggle');
    const micBtn = document.getElementById('micBtn');
    let activeController = null;

    document.addEventListener('click', event => {
        if (!(event.target instanceof Element) || !event.target.closest('.conversation-row')) {
            closeConversationMenus();
        }
    });

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            const menuButton = document.querySelector('.conversation-menu-btn[aria-expanded="true"]');
            closeConversationMenus();
            menuButton?.focus();
        }
    });

    console.log('Éléments trouvés:', { userInput, sendBtn, chatBox, themeToggle });

    // ===== DARK MODE =====
    if (themeToggle) {
        themeToggle.addEventListener('click', function (e) {
            e.preventDefault();
            console.log('Click sur theme toggle');

            // Toggle la classe dark-mode sur body
            document.body.classList.toggle('dark-mode');

            // Change le texte du bouton
            if (document.body.classList.contains('dark-mode')) {
                localStorage.setItem('theme', 'dark');
                console.log('Mode DARK activé');
            } else {
                localStorage.setItem('theme', 'light');
                console.log('Mode LIGHT activé');
            }
        });
    }

    // Charge le thème sauvegardé au démarrage
    const savedTheme = localStorage.getItem('theme');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
        console.log('Thème DARK chargé du localStorage');
    } else {
        console.log('Thème LIGHT par défaut');
    }

    // ===== DICTÉE VOCALE (Web Speech API, sans clé) =====
    const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let voiceBaseText = '';

    if (SpeechRecognitionAPI && micBtn) {
        micBtn.hidden = false;
        recognition = new SpeechRecognitionAPI();
        recognition.lang = 'fr-FR';
        recognition.interimResults = true;
        recognition.continuous = false;

        recognition.onstart = () => setMicState(true);
        recognition.onend = () => setMicState(false);
        recognition.onerror = event => {
            setMicState(false);
            if (event.error === 'not-allowed') {
                displayMessage('Le micro est bloqué. Autorise-le dans les réglages du navigateur pour me parler.', 'bot');
            }
        };
        recognition.onresult = event => {
            let transcript = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
                transcript += event.results[i][0].transcript;
            }
            userInput.value = (voiceBaseText + ' ' + transcript).trim();
        };

        micBtn.addEventListener('click', () => {
            if (micBtn.getAttribute('aria-pressed') === 'true') {
                recognition.stop();
                return;
            }
            voiceBaseText = userInput.value.trim();
            try {
                recognition.start();
            } catch {
                // start() lève une erreur si la dictée tourne déjà
            }
        });
    }

    function setMicState(listening) {
        if (!micBtn) return;
        micBtn.setAttribute('aria-pressed', String(listening));
        micBtn.classList.toggle('listening', listening);
        micBtn.title = listening ? 'Arrêter la dictée' : 'Parler (dictée vocale)';
        micBtn.setAttribute('aria-label', listening ? 'Arrêter la dictée' : 'Parler à voix haute');
        if (!listening) userInput.focus();
    }

    // ===== CHAT FUNCTIONALITY =====
    sendBtn.addEventListener('click', sendMessage);
    logoutBtn.addEventListener('click', logout);
    newChatBtn.addEventListener('click', newConversation);
    collapseSidebarBtn.addEventListener('click', toggleSidebar);
    toggleSidebarBtn.addEventListener('click', toggleSidebar);
    stopBtn.addEventListener('click', function () {
        activeController?.abort();
    });

    userInput.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            sendMessage();
        }
    });

    async function sendMessage() {
        const message = userInput.value.trim();

        if (!message || activeController) {
            return;
        }

        displayMessage(message, 'user');
        setConversationView(true);
        userInput.value = '';

        sendBtn.disabled = true;

        let typingIndicator;
        let requestController;

        try {
            // ===== RÉCUPÈRE LE TOKEN =====
            const token = localStorage.getItem('token');

            if (!token) {
                displayMessage('❌ Tu dois être connectée!', 'bot');
                window.location.href = '/login.html';
                return;
            }

            requestController = new AbortController();
            activeController = requestController;
            sendBtn.hidden = true;
            stopBtn.hidden = false;

            typingIndicator = document.createElement('div');
            typingIndicator.className = 'message bot-message typing-message';
            typingIndicator.setAttribute('aria-label', 'Abass rédige une réponse');
            typingIndicator.innerHTML = '<p><span></span><span></span><span></span></p>';
            chatBox.appendChild(typingIndicator);
            chatBox.scrollTop = chatBox.scrollHeight;

            // ===== APPEL À /api/chat AVEC LE TOKEN =====
            const response = await fetch('/api/chat', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    message,
                    conversationId: localStorage.getItem('currentConversationId')
                }),
                signal: requestController.signal
            });

            if (response.status === 401) {
                typingIndicator.remove();
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                window.location.replace('/login.html');
                return;
            }

            if (!response.ok) {
                const data = await response.json().catch(() => ({}));
                typingIndicator.remove();
                displayMessage(data.error || 'Erreur serveur', 'bot');
                return;
            }

            let streamedMessage;
            const streamResult = await readChatStream(response, text => {
                if (!streamedMessage) {
                    typingIndicator.remove();
                    streamedMessage = displayMessage('', 'bot');
                }

                streamedMessage.textContent += text;
                chatBox.scrollTop = chatBox.scrollHeight;
            });

            typingIndicator?.remove();

            if (streamResult.error) {
                displayMessage(streamResult.error, 'bot');
            }

            if (streamResult.conversation) {
                localStorage.setItem('currentConversationId', streamResult.conversation.id);
                loadConversations();
            }

        } catch (error) {
            typingIndicator?.remove();
            if (error.name === 'AbortError') {
                displayMessage('Réponse interrompue.', 'bot');
            } else {
                console.error('Erreur:', error);
                displayMessage('Oups! Je n\'arrive pas à me connecter au serveur. 😅', 'bot');
            }
        } finally {
            if (activeController === requestController) {
                activeController = null;
            }

            sendBtn.disabled = false;
            sendBtn.hidden = false;
            stopBtn.hidden = true;
        }
    }

    async function readChatStream(response, onText) {
        if (!response.body) {
            throw new Error('Le navigateur ne peut pas lire cette réponse en flux.');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const result = { conversation: null, error: null, completed: false };
        let buffer = '';

        function processEvent(eventText) {
            let eventType = 'message';
            const dataLines = [];

            eventText.split(/\r?\n/).forEach(line => {
                if (line.startsWith('event:')) {
                    eventType = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                    dataLines.push(line.slice(5).trimStart());
                }
            });

            if (dataLines.length === 0) return;

            const eventData = JSON.parse(dataLines.join('\n'));
            if (eventType === 'token' && typeof eventData === 'string') {
                onText(eventData);
            } else if (eventType === 'done') {
                result.conversation = eventData.conversation;
                result.completed = true;
            } else if (eventType === 'error') {
                result.error = eventData.error || 'La réponse n’a pas pu être terminée.';
            }
        }

        while (true) {
            const { done, value } = await reader.read();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });

            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop() || '';
            events.forEach(processEvent);

            if (done) break;
        }

        if (buffer.trim()) {
            processEvent(buffer);
        }

        if (!result.completed && !result.error) {
            result.error = 'La connexion s’est interrompue avant la fin de la réponse.';
        }

        return result;
    }

    function displayMessage(message, sender) {
        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${sender}-message`;

        const messageParagraph = document.createElement('p');
        messageParagraph.textContent = message;

        messageDiv.appendChild(messageParagraph);
        chatBox.appendChild(messageDiv);

        chatBox.scrollTop = chatBox.scrollHeight;
        return messageParagraph;
    }

    // ===== LOAD CONVERSATIONS =====
    function loadConversations() {
        const token = localStorage.getItem('token');

        fetch('/api/conversations', {
            headers: { 'Authorization': `Bearer ${token}` }
        })
            .then(res => {
                if (res.status === 401) {
                    localStorage.removeItem('token');
                    localStorage.removeItem('user');
                    window.location.replace('/login.html');
                    return null;
                }

                return res.json();
            })
            .then(conversations => {
                if (!conversations) return;

                const list = document.getElementById('conversationsList');
                list.innerHTML = '';
                const currentConversationId = localStorage.getItem('currentConversationId');
                const pinnedConversationIds = new Set(getPinnedConversationIds());
                const sortedConversations = [...conversations].sort((first, second) =>
                    Number(pinnedConversationIds.has(String(second.id))) -
                    Number(pinnedConversationIds.has(String(first.id)))
                );

                sortedConversations.forEach(conv => {
                    const row = document.createElement('div');
                    row.className = 'conversation-row';

                    const item = document.createElement('button');
                    item.type = 'button';
                    item.className = 'conversation-item';
                    item.setAttribute('aria-label', `Ouvrir ${conv.title || 'la conversation'}`);

                    const marker = document.createElement('span');
                    marker.className = 'conversation-marker';
                    marker.setAttribute('aria-hidden', 'true');

                    const title = document.createElement('span');
                    title.className = 'conversation-title';
                    title.textContent = conv.title || 'Conversation sans titre';

                    item.append(marker, title);
                    if (String(conv.id) === currentConversationId) {
                        item.classList.add('active');
                        item.setAttribute('aria-current', 'page');
                    }
                    item.addEventListener('click', () => loadConversation(conv.id));

                    const menuButton = document.createElement('button');
                    menuButton.type = 'button';
                    menuButton.className = 'conversation-menu-btn';
                    menuButton.setAttribute('aria-label', `Actions pour ${conv.title || 'la conversation'}`);
                    menuButton.setAttribute('aria-haspopup', 'menu');
                    menuButton.setAttribute('aria-expanded', 'false');
                    menuButton.title = 'Actions de la conversation';
                    menuButton.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';

                    const menu = document.createElement('div');
                    menu.className = 'conversation-menu';
                    menu.setAttribute('role', 'menu');
                    menu.hidden = true;

                    const isPinned = pinnedConversationIds.has(String(conv.id));
                    const actions = [
                        { id: 'pin', label: isPinned ? 'Désépingler' : 'Épingler' },
                        { id: 'rename', label: 'Modifier le titre' },
                        { id: 'delete', label: 'Supprimer', destructive: true }
                    ];

                    actions.forEach(action => {
                        const actionButton = document.createElement('button');
                        actionButton.type = 'button';
                        actionButton.className = action.destructive
                            ? 'conversation-menu-item destructive'
                            : 'conversation-menu-item';
                        actionButton.setAttribute('role', 'menuitem');
                        actionButton.textContent = action.label;
                        actionButton.addEventListener('click', event => {
                            event.stopPropagation();
                            closeConversationMenus();
                            runConversationAction(conv, action.id);
                        });
                        menu.appendChild(actionButton);
                    });

                    menuButton.addEventListener('click', event => {
                        event.stopPropagation();
                        const shouldOpen = menu.hidden;
                        closeConversationMenus();
                        menu.hidden = !shouldOpen;
                        menuButton.setAttribute('aria-expanded', String(shouldOpen));
                        if (shouldOpen) {
                            row.classList.add('menu-open');
                            menu.classList.toggle(
                                'opens-up',
                                row.getBoundingClientRect().bottom + menu.offsetHeight > list.getBoundingClientRect().bottom
                            );
                            menu.querySelector('[role="menuitem"]')?.focus();
                        }
                    });

                    row.classList.toggle('pinned', isPinned);
                    row.append(item, menuButton, menu);
                    list.appendChild(row);
                });
            })
            .catch(err => console.error('Erreur load conversations:', err));
    }

    function getPinnedStorageKey() {
        try {
            const user = JSON.parse(localStorage.getItem('user') || 'null');
            return `abass:pinned-conversations:${user?.id ?? user?.email ?? 'default'}`;
        } catch {
            return 'abass:pinned-conversations:default';
        }
    }

    function getPinnedConversationIds() {
        try {
            const ids = JSON.parse(localStorage.getItem(getPinnedStorageKey()) || '[]');
            return Array.isArray(ids) ? ids.map(String) : [];
        } catch {
            return [];
        }
    }

    function savePinnedConversationIds(ids) {
        localStorage.setItem(getPinnedStorageKey(), JSON.stringify(ids));
    }

    function closeConversationMenus() {
        document.querySelectorAll('.conversation-menu:not([hidden])').forEach(menu => {
            menu.hidden = true;
            const row = menu.closest('.conversation-row');
            row?.classList.remove('menu-open');
            row?.querySelector('.conversation-menu-btn')?.setAttribute('aria-expanded', 'false');
        });
    }

    async function runConversationAction(conversation, action) {
        const conversationId = String(conversation.id);

        if (action === 'pin') {
            const pinnedIds = new Set(getPinnedConversationIds());
            if (pinnedIds.has(conversationId)) {
                pinnedIds.delete(conversationId);
            } else {
                pinnedIds.add(conversationId);
            }
            savePinnedConversationIds([...pinnedIds]);
            loadConversations();
            return;
        }

        if (action === 'rename') {
            const requestedTitle = window.prompt('Modifier le titre de la conversation', conversation.title || '');
            const title = requestedTitle?.trim();
            if (!title) return;

            try {
                const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${localStorage.getItem('token')}`
                    },
                    body: JSON.stringify({ title })
                });

                if (response.status === 401) return logout();
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || 'Impossible de modifier le titre');
                loadConversations();
            } catch (error) {
                window.alert(error.message);
            }
            return;
        }

        if (action === 'delete' && window.confirm(`Supprimer « ${conversation.title} » et tous ses messages ?`)) {
            try {
                const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
                });

                if (response.status === 401) return logout();
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || 'Impossible de supprimer la conversation');

                savePinnedConversationIds(getPinnedConversationIds().filter(id => id !== conversationId));
                if (localStorage.getItem('currentConversationId') === conversationId) {
                    localStorage.removeItem('currentConversationId');
                    chatBox.querySelectorAll('.message').forEach(message => message.remove());
                    setConversationView(false);
                }
                loadConversations();
            } catch (error) {
                window.alert(error.message);
            }
        }
    }

    function loadConversation(conversationId) {
        const token = localStorage.getItem('token');

        fetch(`/api/conversations/${conversationId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        })
            .then(res => res.json())
            .then(data => {
                chatBox.querySelectorAll('.message').forEach(message => message.remove());
                setConversationView(data.messages.length > 0);

                data.messages.forEach(msg => {
                    displayMessage(msg.content, msg.sender);
                });

                localStorage.setItem('currentConversationId', conversationId);
                loadConversations();
            })
            .catch(err => console.error('Erreur load conversation:', err));
    }

    function newConversation() {
        const token = localStorage.getItem('token');

        fetch('/api/conversations', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` }
        })
            .then(res => res.json())
            .then(conv => {
                localStorage.setItem('currentConversationId', conv.id);
                chatBox.querySelectorAll('.message').forEach(message => message.remove());
                setConversationView(false);
                loadConversations();
            })
            .catch(err => console.error('Erreur new conversation:', err));
    }

    function logout() {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        localStorage.removeItem('currentConversationId');
        window.location.replace('/login.html');
    }

    function setConversationView(hasMessages) {
        welcomeState.hidden = hasMessages;
        chatContainer.classList.toggle('has-messages', hasMessages);
    }

    // ===== CHARGE LES CONVERSATIONS AU DÉMARRAGE =====
    loadConversations();

    // Sur mobile, la barre latérale est un tiroir replié par défaut
    if (window.matchMedia('(max-width: 700px)').matches) {
        document.querySelector('.sidebar').classList.add('hidden');
        toggleSidebarBtn.setAttribute('aria-expanded', 'false');
        toggleSidebarBtn.setAttribute('aria-label', 'Afficher les conversations');
        toggleSidebarBtn.setAttribute('title', 'Afficher les conversations');
    }

    // ===== TOGGLE SIDEBAR =====
    function toggleSidebar() {
        const sidebar = document.querySelector('.sidebar');
        const isCollapsed = sidebar.classList.toggle('hidden');
        const label = isCollapsed ? 'Afficher les conversations' : 'Réduire la barre latérale';

        toggleSidebarBtn.setAttribute('aria-label', label);
        toggleSidebarBtn.setAttribute('title', label);
        toggleSidebarBtn.setAttribute('aria-expanded', String(!isCollapsed));

        if (isCollapsed) {
            toggleSidebarBtn.focus();
        } else {
            collapseSidebarBtn.focus();
        }
    }
});