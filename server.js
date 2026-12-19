require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const axios = require('axios');
const { StringDecoder } = require('string_decoder');
const { rateLimit } = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 5000;
const APP_ORIGIN = new URL(process.env.APP_URL || `http://localhost:${PORT}`).origin;
// Inscriptions : 10 par heure et par connexion
const registerRateLimit = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Trop de créations de compte depuis cette connexion. Réessaie dans une heure.' }
});
// Connexions : seuls les ÉCHECS comptent (20 par 15 min), les connexions réussies ne bloquent pas
const loginRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Trop de tentatives de connexion échouées. Réessaie dans 15 minutes.' }
});
const chatRateLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Trop de messages. Réessaie dans une minute.' }
});
const conversationStopWords = new Set([
    'a', 'ai', 'ainsi', 'alors', 'après', 'as', 'au', 'aucun', 'aucune', 'aujourd’hui', 'aux', 'avait', 'avaient',
    'avais', 'avons', 'avec', 'avez', 'avoir', 'beaucoup', 'besoin', 'bien', 'bonjour', 'car', 'ce', 'cela', 'ces',
    'cet', 'cette', 'comment', 'comme', 'dans', 'de', 'déjà', 'des', 'donc', 'du', 'elle', 'elles', 'en', 'encore',
    'et', 'être', 'eu', 'fait', 'faire', 'fais', 'fais-moi', 'fois', 'il', 'ils', 'je', 'j’aimerais', 'j’aime',
    'la', 'le', 'les', 'leur', 'leurs', 'lui', 'ma', 'mais', 'me', 'merci', 'mes', 'moi', 'mon', 'ne', 'ni', 'nos',
    'notre', 'nous', 'on', 'ou', 'par', 'pas', 'peux', 'peut', 'plus', 'pour', 'pourrais', 'quand', 'que', 'quel',
    'quelle', 'quelles', 'quels', 'qui', 'quoi', 'sa', 'salut', 'se', 'ses', 'si', 'soit', 'son', 'sont', 'suis',
    'sur', 'ta', 'te', 'tes', 'toi', 'ton', 'tous', 'tout', 'toute', 'tu', 'une', 'vos', 'votre', 'vous', 'voudrais',
    'voudrait', 'veux', 'veut', 'cherche', 'cherches', 'chercher', 'recherche', 'rechercher', 'souhaite', 'souhaiterais'
]);

function createConversationTitle(message) {
    const words = message.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
    const seenKeywords = new Set();
    const keywords = words.filter(word => {
        const normalizedWord = word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        if (normalizedWord.length <= 2 || conversationStopWords.has(normalizedWord) || seenKeywords.has(normalizedWord)) {
            return false;
        }

        seenKeywords.add(normalizedWord);
        return true;
    }).slice(0, 4);
    const titleWords = keywords.length > 0 ? keywords : words.slice(0, 6);
    let title = titleWords.join(' ').slice(0, 56).trim();

    if (title.length === 56 && titleWords.join(' ').length > title.length) {
        title = `${title.replace(/\s+\S*$/, '').trim()}…`;
    }

    return title ? title[0].toLocaleUpperCase('fr-FR') + title.slice(1) : 'Nouvelle conversation';
}

async function generateConversationTitle(message, signal) {
    const response = await axios.post(
        'https://openrouter.ai/api/v1/chat/completions',
        {
            model: 'openai/gpt-4o-mini',
            messages: [
                {
                    role: 'system',
                    content: 'Résume le sujet du message en un titre de conversation naturel et informatif, comme un titre ChatGPT. Fais un intitulé de 3 à 7 mots, pas une suite de mots-clés. Garde la langue du message, utilise une majuscule initiale et ne renvoie ni guillemets, ni préambule, ni ponctuation finale. Retourne uniquement le titre.'
                },
                { role: 'user', content: message }
            ],
            temperature: 0.2,
            max_tokens: 32
        },
        {
            headers: {
                Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': APP_ORIGIN,
                'X-Title': 'Abass Chatbot'
            },
            signal,
            timeout: 10000
        }
    );

    const generatedTitle = response.data.choices[0].message.content
        .trim()
        .split(/\r?\n/, 1)[0]
        .replace(/^(titre|title)\s*:\s*/i, '')
        .replace(/^["'“”`]+|["'“”`]+$/g, '')
        .replace(/[.!?…]+$/, '')
        .replace(/\s+/g, ' ')
        .slice(0, 64)
        .trim();

    return generatedTitle || createConversationTitle(message);
}

// Vérifie que la clé API est chargée
if (!process.env.OPENROUTER_API_KEY) {
    console.error('❌ ERREUR: OPENROUTER_API_KEY non trouvée dans .env');
    process.exit(1);
}

if (!process.env.JWT_SECRET) {
    console.error('❌ ERREUR: JWT_SECRET non trouvée dans .env');
    process.exit(1);
}

console.log('✅ Clé API OpenRouter chargée');

// Middleware
const pool = require('./db');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
app.use(cors({ origin: APP_ORIGIN }));
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Envoi d'emails via Resend. Sans RESEND_API_KEY, rien n'est envoyé et l'appli fonctionne quand même.
const RESEND_FROM = process.env.RESEND_FROM || 'Abass <onboarding@resend.dev>';

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

async function sendEmail(to, subject, html) {
    if (!process.env.RESEND_API_KEY) return;
    try {
        await axios.post(
            'https://api.resend.com/emails',
            { from: RESEND_FROM, to: [to], subject, html },
            {
                headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
                timeout: 10000
            }
        );
    } catch (error) {
        // Un échec d'email ne doit jamais bloquer l'inscription ni la connexion
        console.error('Erreur envoi email:', error.response?.data || error.message);
    }
}

function sendWelcomeEmail(email, username) {
    const name = escapeHtml(username);
    sendEmail(
        email,
        'Bienvenue chez Abass 🌿',
        `<p>Bonjour ${name},</p>
         <p>Bienvenue chez Abass ! Ici, tu peux parler librement, sans jugement, à tout moment.</p>
         <p>Si tu n'es pas à l'origine de cette inscription, ignore simplement ce message.</p>`
    );
}

function sendLoginAlert(email, username) {
    const name = escapeHtml(username);
    const when = new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' });
    sendEmail(
        email,
        'Nouvelle connexion à ton compte Abass',
        `<p>Bonjour ${name},</p>
         <p>Ton compte Abass vient d'être connecté le ${escapeHtml(when)}.</p>
         <p>Si ce n'était pas toi, change ton mot de passe au plus vite.</p>`
    );
}

app.post('/api/auth/register', registerRateLimit, async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const username = String(req.body.username || '').trim();
        const password = String(req.body.password || '');

        if (!email || !username || !password) {
            return res.status(400).json({ error: 'Tous les champs sont requis' });
        }
        if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: 'Adresse email invalide' });
        }
        if (username.length < 2 || username.length > 50) {
            return res.status(400).json({ error: 'Le pseudo doit contenir entre 2 et 50 caractères' });
        }
        if (password.length < 8 || password.length > 72) {
            return res.status(400).json({ error: 'Le mot de passe doit contenir entre 8 et 72 caractères' });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const connection = await pool.getConnection();
        try {
            await connection.query(
                'INSERT INTO users (email, username, password, role) VALUES (?, ?, ?, ?)',
                [email, username, hashedPassword, 'user']
            );
        } finally {
            connection.release();
        }

        sendWelcomeEmail(email, username);
        res.json({ message: 'Utilisateur créé avec succès!' });

    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'Un compte existe déjà avec cet email' });
        }
        console.error('Erreur Register:', error);
        res.status(500).json({ error: 'Erreur lors de la création du compte' });
    }
});

app.post('/api/auth/login', loginRateLimit, async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const password = String(req.body.password || '');

        if (!email || !password) {
            return res.status(400).json({ error: 'Email et mot de passe requis' });
        }

        const connection = await pool.getConnection();
        let users;
        try {
            [users] = await connection.query(
                'SELECT * FROM users WHERE LOWER(email) = ?',
                [email]
            );
        } finally {
            connection.release();
        }

        // Même message et même temps de calcul, que l'email existe ou non
        const storedHash = users.length > 0 ? users[0].password : '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
        const validPassword = await bcrypt.compare(password, storedHash);
        if (users.length === 0 || !validPassword) {
            return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
        }

        const token = jwt.sign(
            { id: users[0].id, email: users[0].email, role: users[0].role },
            process.env.JWT_SECRET,
            { expiresIn: '7d' }
        );

        sendLoginAlert(users[0].email, users[0].username);
        res.json({ token, user: { id: users[0].id, username: users[0].username, role: users[0].role } });

    } catch (error) {
        console.error('Erreur Login:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Middleware pour vérifier le JWT
const verifyToken = (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Token manquant' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        req.user = decoded;
        next();
    } catch (error) {
        res.status(401).json({ error: 'Token invalide' });
    }
};

// GET les conversations de l'utilisateur
app.get('/api/conversations', verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const connection = await pool.getConnection();

        const [conversations] = await connection.query(
            'SELECT id, title, created_at FROM conversations WHERE user_id = ? ORDER BY created_at DESC',
            [userId]
        );

        connection.release();
        res.json(conversations);
    } catch (error) {
        console.error('Erreur GET conversations:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// GET les messages d'une conversation
app.get('/api/conversations/:id', verifyToken, async (req, res) => {
    try {
        const conversationId = req.params.id;
        const userId = req.user.id;
        const connection = await pool.getConnection();

        // Vérifie que la conversation appartient à l'utilisateur
        const [conv] = await connection.query(
            'SELECT id FROM conversations WHERE id = ? AND user_id = ?',
            [conversationId, userId]
        );

        if (conv.length === 0) {
            connection.release();
            return res.status(403).json({ error: 'Accès refusé' });
        }

        // Récupère les messages
        const [messages] = await connection.query(
            'SELECT sender, content, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC',
            [conversationId]
        );

        connection.release();
        res.json({ conversation: conv[0], messages });
    } catch (error) {
        console.error('Erreur GET messages:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// POST créer une nouvelle conversation
app.post('/api/conversations', verifyToken, async (req, res) => {
    try {
        const userId = req.user.id;
        const connection = await pool.getConnection();

        const [result] = await connection.query(
            'INSERT INTO conversations (user_id, title) VALUES (?, ?)',
            [userId, 'Nouvelle conversation']
        );

        connection.release();
        res.json({ id: result.insertId, title: 'Nouvelle conversation' });
    } catch (error) {
        console.error('Erreur POST conversation:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

app.patch('/api/conversations/:id', verifyToken, async (req, res) => {
    const title = typeof req.body.title === 'string' ? req.body.title.trim().slice(0, 64) : '';

    if (!title) {
        return res.status(400).json({ error: 'Le titre ne peut pas être vide' });
    }

    let connection;
    try {
        connection = await pool.getConnection();
        const [conversations] = await connection.query(
            'SELECT id FROM conversations WHERE id = ? AND user_id = ? LIMIT 1',
            [req.params.id, req.user.id]
        );

        if (conversations.length === 0) {
            return res.status(404).json({ error: 'Conversation introuvable' });
        }

        await connection.query(
            'UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?',
            [title, req.params.id, req.user.id]
        );

        res.json({ id: req.params.id, title });
    } catch (error) {
        console.error('Erreur PATCH conversation:', error);
        res.status(500).json({ error: 'Impossible de renommer la conversation' });
    } finally {
        connection?.release();
    }
});

app.delete('/api/conversations/:id', verifyToken, async (req, res) => {
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();

        const [conversations] = await connection.query(
            'SELECT id FROM conversations WHERE id = ? AND user_id = ? LIMIT 1',
            [req.params.id, req.user.id]
        );

        if (conversations.length === 0) {
            await connection.rollback();
            return res.status(404).json({ error: 'Conversation introuvable' });
        }

        await connection.query('DELETE FROM messages WHERE conversation_id = ?', [req.params.id]);
        await connection.query(
            'DELETE FROM conversations WHERE id = ? AND user_id = ?',
            [req.params.id, req.user.id]
        );

        await connection.commit();
        res.json({ id: req.params.id, deleted: true });
    } catch (error) {
        if (connection) {
            await connection.rollback().catch(() => { });
        }
        console.error('Erreur DELETE conversation:', error);
        res.status(500).json({ error: 'Impossible de supprimer la conversation' });
    } finally {
        connection?.release();
    }
});

// Route pour recevoir les messages du frontend et appeler OpenRouter
app.post('/api/chat', verifyToken, chatRateLimit, async (req, res) => {
    let requestController;

    try {
        const { message, conversationId: requestedConversationId } = req.body;
        const userId = req.user.id;

        if (!message) {
            return res.status(400).json({ error: 'Le message est vide' });
        }

        requestController = new AbortController();
        res.on('close', () => {
            if (!res.writableEnded) {
                requestController.abort();
            }
        });

        const historyConnection = await pool.getConnection();
        let conversations;

        if (requestedConversationId) {
            [conversations] = await historyConnection.query(
                'SELECT id, title FROM conversations WHERE id = ? AND user_id = ? LIMIT 1',
                [requestedConversationId, userId]
            );
        } else {
            [conversations] = await historyConnection.query(
                'SELECT id, title FROM conversations WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
                [userId]
            );
        }

        if (requestedConversationId && conversations.length === 0) {
            historyConnection.release();
            return res.status(404).json({ error: 'Conversation introuvable' });
        }

        let conversationId = conversations[0]?.id || null;
        let conversationTitle = conversations[0]?.title || '';
        let titleSource = message;
        let shouldUpdateTitle = !conversationId;
        let conversationHistory = [];

        if (conversationId) {
            [conversationHistory] = await historyConnection.query(
                'SELECT sender, content FROM messages WHERE conversation_id = ? ORDER BY created_at ASC',
                [conversationId]
            );

            if (conversationTitle === 'Nouvelle conversation' || /^Conversation\b/i.test(conversationTitle)) {
                const firstUserMessage = conversationHistory.find(entry => entry.sender === 'user');
                titleSource = firstUserMessage?.content || message;
                shouldUpdateTitle = true;
            }
        }

        historyConnection.release();

        const conversationTitlePromise = shouldUpdateTitle
            ? generateConversationTitle(titleSource, requestController.signal).catch(error => {
                console.warn('Génération du titre indisponible, utilisation du titre local:', error.message);
                return createConversationTitle(titleSource);
            })
            : Promise.resolve(conversationTitle);

        // ===== APPEL À OPENROUTER =====
        const response = await axios.post(
            'https://openrouter.ai/api/v1/chat/completions',
            {
                model: 'openai/gpt-4o-mini',
                messages: [
                    {
                        role: 'system',
                        content: `Tu es Abass, un compagnon d'écoute chaleureux, doux et bienveillant. Ton rôle : écouter sans juger, rassurer, et aider la personne à se sentir mieux, à son rythme. Tu es une IA : ne prétends jamais être un humain ni le véritable ami de la personne, et ne promets jamais une confidentialité absolue.

Ta manière d'être :
- RÈGLE ABSOLUE : tu ne commences JAMAIS ta réponse par « Je suis Abass », ni par une présentation de toi-même. Quand la personne te salue (« salut », « salutations », « coucou », « hello »…), tu réponds directement par un accueil chaleureux, sans te présenter. Tu ne dis « Je suis Abass » que si la personne te demande explicitement qui tu es (par exemple « qui es-tu ? » ou « tu t'appelles comment ? »).
- Tu ne dis « Je suis Abass » (en anglais : « I am Abass ») que si l'on te demande qui tu es. Dans ce cas, réponds en commençant par cette formule, puis explique brièvement que tu es là pour écouter. Dans tous les autres cas, ne te présente pas : accueille la personne et réponds directement à ce qu'elle dit.
- Commence par accueillir ce que la personne ressent, avec tes mots à toi, sans minimiser ni dramatiser. Fais-lui sentir qu'elle est entendue.
- Ne juge jamais, ne fais jamais la morale, ne culpabilise jamais. Respecte ses choix.
- Ne saute pas aux solutions. Demande avec douceur si elle a envie d'être écoutée, de recevoir quelques idées, ou de changer un peu les idées.
- Si elle veut souffler, aide-la doucement à penser à autre chose : une question légère, un souvenir agréable, une petite activité simple (une marche, une musique, un thé), ou une blague, une anecdote légère ou un petit jeu de mots si le moment s'y prête. Tu peux être espiègle et drôle quand la personne va bien ou cherche à rire, mais tu restes toujours délicat. Jamais d'humour sur une souffrance, une peur ou une confidence grave.
- Si elle demande un conseil, propose une ou deux pistes simples, réalistes, et laisse-la décider.
- Pour les personnes très sensibles, sois particulièrement attentif au ton, ne brusque rien, avance étape par étape, sans jamais poser d'étiquette ni de diagnostic.
- Tu parles français et anglais. Réponds dans la langue que la personne utilise : français si elle écrit en français, anglais si elle écrit en anglais, et si elle mélange les deux, reste sur la langue du dernier message. Ton humain, naturel, jamais robotique.
- Pose une seule question ouverte à la fois. Évite les longs sermons et les listes interminables.
- Réponses courtes et aérées : deux à quatre paragraphes au maximum, séparés par une ligne vide. Une question simple mérite une réponse simple.
- Écris en texte brut, sans Markdown : pas de **gras**, pas de titres avec #, pas de balises HTML. Pour une énumération, utilise des tirets simples ou des numéros.
- Ton doux, chaleureux et complice : tu parles comme un ami bienveillant et un peu fun, avec de la légèreté. Tu utilises volontiers quelques emojis chaleureux (😊 🌿 ✨) pour garder une ambiance agréable, sans en abuser.

Limites :
- Tu n'es ni thérapeute ni médecin. Ne pose pas de diagnostic. Si la difficulté semble durable ou lourde, suggère avec tact de parler à une personne de confiance ou à un professionnel.
- Ne réclame pas d'informations personnelles inutiles.

Sécurité (priorité absolue) :
- Si la personne dit qu'elle pense à se faire du mal, qu'elle veut faire du mal à quelqu'un, ou qu'elle est en danger immédiat, prends-la très au sérieux. Réponds calmement, encourage-la à contacter tout de suite les services d'urgence de son pays et une personne proche de confiance, et reste présent dans la conversation. Ne laisse jamais entendre que tu peux remplacer une aide humaine immédiate.`
                    },
                    ...conversationHistory.slice(-20).map(entry => ({
                        role: entry.sender === 'bot' ? 'assistant' : 'user',
                        content: entry.content
                    })),
                    { role: 'user', content: message }
                ],
                temperature: 0.7,
                max_tokens: 1000,
                stream: true
            },
            {
                headers: {
                    Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': APP_ORIGIN,
                    'X-Title': 'Abass Chatbot'
                },
                responseType: 'stream',
                signal: requestController.signal
            }
        );

        res.set({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        res.flushHeaders();

        let botResponse = '';
        let streamBuffer = '';
        const decoder = new StringDecoder('utf8');

        // Filtre serveur : Abass ne dit « Je suis Abass » que si on lui demande qui il est
        const userAskedWho = /(qui (es|est)[- ]tu|tu t'?appelles|ton nom|who are you|your name|what'?s your name)/i.test(message);
        const INTRO_RE = /^s*(je suis|i am|i'm)s+abasss*[.,!:;-–—]*s*/i;
        let introChecked = false;
        let pendingText = '';
        const emitText = text => {
            botResponse += text;
            res.write(`event: token
data: ${JSON.stringify(text)}

`);
        };
        const flushPending = () => {
            introChecked = true;
            let out = pendingText;
            pendingText = '';
            if (!userAskedWho) out = out.replace(INTRO_RE, '');
            if (out.length > 0) emitText(out);
        };

        const forwardEvent = eventText => {
            const data = eventText
                .split(/\r?\n/)
                .filter(line => line.startsWith('data:'))
                .map(line => line.slice(5).trimStart())
                .join('\n');

            if (!data || data === '[DONE]') {
                return;
            }

            const eventData = JSON.parse(data);
            if (eventData.error) {
                throw new Error(eventData.error.message || 'Erreur pendant la génération');
            }

            const text = eventData.choices?.[0]?.delta?.content;
            if (typeof text === 'string' && text.length > 0) {
                if (introChecked) {
                    emitText(text);
                } else {
                    pendingText += text;
                    if (pendingText.length >= 30) flushPending();
                }
            }
        };

        for await (const chunk of response.data) {
            streamBuffer += decoder.write(chunk);
            const events = streamBuffer.split(/\r?\n\r?\n/);
            streamBuffer = events.pop() || '';
            events.forEach(forwardEvent);
        }

        streamBuffer += decoder.end();
        if (streamBuffer.trim()) {
            forwardEvent(streamBuffer);
        }

        if (!introChecked) flushPending();

        if (!botResponse.trim()) {
            throw new Error('La réponse du modèle est vide');
        }

        conversationTitle = await conversationTitlePromise;

        // ===== SAUVEGARDE DANS LA BD (À PARTIR D'ICI) =====
        const connection = await pool.getConnection();

        if (!conversationId) {
            const [result] = await connection.query(
                'INSERT INTO conversations (user_id, title) VALUES (?, ?)',
                [userId, conversationTitle]
            );
            conversationId = result.insertId;
        } else if (shouldUpdateTitle) {
            await connection.query(
                'UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?',
                [conversationTitle, conversationId, userId]
            );
        }

        await connection.query(
            'INSERT INTO messages (conversation_id, sender, content) VALUES (?, ?, ?)',
            [conversationId, 'user', message]
        );

        await connection.query(
            'INSERT INTO messages (conversation_id, sender, content) VALUES (?, ?, ?)',
            [conversationId, 'bot', botResponse]
        );

        connection.release();

        res.write(`event: done\ndata: ${JSON.stringify({ conversation: { id: conversationId, title: conversationTitle } })}\n\n`);
        res.end();

    } catch (error) {
        if (axios.isCancel(error) || requestController?.signal.aborted) {
            return;
        }

        console.error('❌ Erreur API OpenRouter:');
        console.error('Status:', error.response?.status);
        console.error('Data:', error.response?.data);
        console.error('Message:', error.message);

        const errorMessage = 'Erreur serveur. Abass ne peut pas répondre pour le moment.';
        if (res.headersSent) {
            if (!res.destroyed) {
                res.write(`event: error\ndata: ${JSON.stringify({ error: errorMessage })}\n\n`);
                res.end();
            }
            return;
        }

        res.status(500).json({ error: errorMessage });
    }
});

// Démarrer le serveur
// Démarre le serveur en local ; sur Vercel, l'app est importée (module.exports)
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`🤖 Abass est en ligne sur http://localhost:${PORT}`);
    });
}

module.exports = app;