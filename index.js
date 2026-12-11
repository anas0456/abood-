const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { Client } = require('discord.js-selfbot-v13');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

// تقديم صفحة الواجهة الرئيسية
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// مسار مخصص لفحص UptimeRobot
app.get('/ping', (req, res) => {
    res.status(200).send('Bot is alive!');
});

// حالة السيلف بوت والإعدادات المحفوظة في الذاكرة
let client = null;
let isConnected = false;
let isSending = false;
let sendTimeout = null;
let currentMessageIndex = 0;

let config = {
    token: '',
    channelId: '',
    mode: 'single', // 'single' or 'multi'
    singleMessage: '',
    multiMessages: [],
    delay: 5000 // بالملي ثانية
};

// دالة إرسال السجلات للواجهة (CMD)
function addLog(message, type = 'info') {
    const time = new Date().toLocaleTimeString('en-US', { hour12: false });
    const logEntry = { time, message, type };
    console.log(`[${time}] ${message}`);
    io.emit('log', logEntry);
}

// دالة تحديث الحالة للواجهة
function broadcastStatus() {
    io.emit('status', {
        isConnected,
        isSending,
        userTag: client && client.user ? client.user.tag : null,
        config: {
            ...config,
            token: config.token ? '********' : '' // إخفاء التوكن عند الإرسال للواجهة للأمان
        }
    });
}

// حلقة إرسال الرسائل
async function startSendingLoop() {
    if (!isConnected || !client) {
        addLog('فشل البدء: الحساب غير متصل بالديسكورد!', 'error');
        isSending = false;
        broadcastStatus();
        return;
    }

    if (!config.channelId) {
        addLog('فشل البدء: لم يتم تحديد آيدي الروم (Channel ID)!', 'error');
        isSending = false;
        broadcastStatus();
        return;
    }

    const channel = client.channels.cache.get(config.channelId);
    if (!channel) {
        addLog(`لم يتم العثور على الروم بالآيدي: ${config.channelId}`, 'error');
        isSending = false;
        broadcastStatus();
        return;
    }

    isSending = true;
    currentMessageIndex = 0;
    addLog(`تم بدء الإرسال التلقائي في روم: #${channel.name || config.channelId}`, 'success');
    broadcastStatus();

    const sendNext = async () => {
        if (!isSending || !isConnected) return;

        let textToSend = '';
        if (config.mode === 'single') {
            textToSend = config.singleMessage;
        } else {
            if (config.multiMessages.length === 0) {
                addLog('قائمة الرسائل المتعددة فارغة!', 'error');
                stopSendingLoop();
                return;
            }
            textToSend = config.multiMessages[currentMessageIndex];
            currentMessageIndex = (currentMessageIndex + 1) % config.multiMessages.length;
        }

        if (!textToSend || textToSend.trim() === '') {
            addLog('الرسالة فارغة، تم إيقاف الإرسال.', 'error');
            stopSendingLoop();
            return;
        }

        try {
            await channel.send(textToSend);
            const preview = textToSend.length > 35 ? textToSend.substring(0, 35) + '...' : textToSend;
            addLog(`تم إرسال: "${preview}"`, 'send');
        } catch (err) {
            addLog(`خطأ أثناء الإرسال: ${err.message}`, 'error');
        }

        if (isSending) {
            sendTimeout = setTimeout(sendNext, Math.max(1000, Number(config.delay)));
        }
    };

    sendNext();
}

function stopSendingLoop() {
    isSending = false;
    if (sendTimeout) clearTimeout(sendTimeout);
    addLog('تم إيقاف إرسال الرسائل.', 'warn');
    broadcastStatus();
}

// الاتصال عبر Socket.io مع الواجهة
io.on('connection', (socket) => {
    broadcastStatus();

    // تسجيل الدخول بالتوكن
    socket.on('login', async (token) => {
        if (!token || token.trim() === '') {
            addLog('يرجى إدخال توكن صحيح.', 'error');
            return;
        }

        if (client) {
            stopSendingLoop();
            client.destroy();
            client = null;
            isConnected = false;
        }

        config.token = token.trim();
        addLog('جاري محاولة الاتصال بحساب ديسكورد...', 'info');

        client = new Client({ checkUpdate: false });

        client.on('ready', () => {
            isConnected = true;
            addLog(`تم تسجيل الدخول بنجاح باسم: ${client.user.tag}`, 'success');
            broadcastStatus();
        });

        client.on('disconnect', () => {
            isConnected = false;
            stopSendingLoop();
            addLog('انقطع الاتصال بالديسكورد!', 'error');
            broadcastStatus();
        });

        try {
            await client.login(config.token);
        } catch (err) {
            isConnected = false;
            addLog(`فشل تسجيل الدخول: التوكن غير صالح أو هناك مشكلة (${err.message})`, 'error');
            broadcastStatus();
        }
    });

    // تسجيل الخروج
    socket.on('logout', () => {
        stopSendingLoop();
        if (client) {
            client.destroy();
            client = null;
        }
        isConnected = false;
        config.token = '';
        addLog('تم قطع الاتصال وتسجيل الخروج.', 'warn');
        broadcastStatus();
    });

    // حفظ الإعدادات
    socket.on('saveConfig', (newConfig) => {
        config.channelId = newConfig.channelId.trim();
        config.mode = newConfig.mode;
        config.singleMessage = newConfig.singleMessage;
        config.multiMessages = newConfig.multiMessages;
        config.delay = Number(newConfig.delay) || 5000;

        addLog('تم حفظ الإعدادات بنجاح.', 'success');
        broadcastStatus();
    });

    // تشغيل الإرسال
    socket.on('startSending', () => {
        if (!isSending) startSendingLoop();
    });

    // إيقاف الإرسال
    socket.on('stopSending', () => {
        if (isSending) stopSendingLoop();
    });
});

server.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
