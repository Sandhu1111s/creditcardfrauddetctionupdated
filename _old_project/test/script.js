// ==========================================================================
// FraudShield Application Client Engine
// ==========================================================================

let API_BASE = (window.FRAUD_API_URL || 'http://localhost:5000').replace(/\/$/, '');
if (window.location.port === '5000') {
    API_BASE = window.location.origin;
}

const $ = selector => document.querySelector(selector);
const $$ = selector => document.querySelectorAll(selector);

let csrfToken = '';
let currentUser = null;
let historyPage = 1;
let historyPages = 1;
let isBackendOnline = false;
let demoModeActive = false;

// --------------------------------------------------------------------------
// Toast Notification Engine
// --------------------------------------------------------------------------
function showToast(message, type = 'info', duration = 4500) {
    const container = $('#toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const iconClass = type === 'success' ? 'fa-circle-check' : (type === 'error' ? 'fa-triangle-exclamation' : 'fa-circle-info');

    toast.innerHTML = `
        <i class="fa-solid ${iconClass} toast-icon"></i>
        <div class="toast-msg">${message}</div>
        <button type="button" class="toast-close" aria-label="Close notification">&times;</button>
    `;

    toast.querySelector('.toast-close').addEventListener('click', () => toast.remove());
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.transition = 'opacity 0.3s, transform 0.3s';
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(20px)';
        setTimeout(() => toast.remove(), 320);
    }, duration);
}

// --------------------------------------------------------------------------
// Status Indicator Engine
// --------------------------------------------------------------------------
function updateApiStatus(state, label) {
    const badge = $('#apiStatusBadge');
    const text = $('#apiStatusText');
    if (!badge || !text) return;

    badge.className = `status-pill status-${state}`;
    text.textContent = label;
}

async function checkBackendHealth() {
    const candidates = [API_BASE];
    if (API_BASE.includes('localhost')) {
        candidates.push(API_BASE.replace('localhost', '127.0.0.1'));
    } else if (API_BASE.includes('127.0.0.1')) {
        candidates.push(API_BASE.replace('127.0.0.1', 'localhost'));
    }

    for (const base of candidates) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 2000);
            const res = await fetch(`${base}/api/health`, {
                signal: controller.signal,
                credentials: 'include'
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                API_BASE = base;
                const wasOffline = !isBackendOnline;
                isBackendOnline = true;
                demoModeActive = false;
                updateApiStatus('online', 'API Connected (Flask)');
                if (wasOffline && window.hasShownInitialStatus) {
                    showToast('Connected to live Flask backend.', 'success', 2500);
                }
                return true;
            }
        } catch (_err) {
            // Try next candidate
        }
    }

    isBackendOnline = false;
    updateApiStatus('demo', 'Demo Mode (API Offline)');
    return false;
}

// Auto-check for backend every 4 seconds when offline
setInterval(async () => {
    if (!isBackendOnline) {
        await checkBackendHealth();
    }
}, 4000);

// --------------------------------------------------------------------------
// Monthly Calendar Mapper & Offline Store
// --------------------------------------------------------------------------
const CALENDAR_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const userTransactionsStore = {};

function parseMonthlyStats(monthlyInput) {
    const counts = new Array(12).fill(0);

    if (Array.isArray(monthlyInput)) {
        monthlyInput.forEach(entry => {
            if (!entry) return;
            const count = Number(entry.total) || 0;
            const m = String(entry.month || '').trim();

            // 1. Format: "YYYY-MM" (e.g. "2026-11" -> month index 10 = Nov)
            const matchYm = m.match(/^\d{4}-(\d{1,2})$/);
            if (matchYm) {
                const idx = parseInt(matchYm[1], 10) - 1;
                if (idx >= 0 && idx < 12) {
                    counts[idx] += count;
                    return;
                }
            }

            // 2. Format: "1" to "12" or "01" to "12"
            const num = parseInt(m, 10);
            if (!isNaN(num) && num >= 1 && num <= 12 && !isNaN(m)) {
                counts[num - 1] += count;
                return;
            }

            // 3. Format: "Jan", "Feb", "November", etc.
            const nameIdx = CALENDAR_MONTHS.findIndex(name => m.toLowerCase().startsWith(name.toLowerCase()));
            if (nameIdx !== -1) {
                counts[nameIdx] += count;
                return;
            }
        });
    }

    return counts;
}

function getActiveTransactions() {
    const key = currentUser ? (currentUser.email || currentUser.id || 'default') : 'guest';
    if (!userTransactionsStore[key]) {
        userTransactionsStore[key] = [];
    }
    return userTransactionsStore[key];
}

function handleDemoApi(path, options = {}) {
    const url = new URL(path, 'http://localhost');
    const pathname = url.pathname;
    const method = (options.method || 'GET').toUpperCase();

    if (pathname === '/api/csrf-token') {
        csrfToken = 'demo-csrf-token-xyz';
        return Promise.resolve({ csrf_token: csrfToken });
    }

    if (pathname === '/api/auth/me') {
        if (!currentUser) return Promise.reject(new Error("Authentication required."));
        return Promise.resolve({ user: currentUser });
    }

    if (pathname === '/api/auth/login') {
        let body = {};
        try { body = JSON.parse(options.body || '{}'); } catch {}
        currentUser = {
            id: 1,
            name: body.email ? body.email.split('@')[0].replace('.', ' ') : "Analyst",
            email: body.email || "user@fraudshield.io",
            role: "user",
            is_active: true,
            created_at: new Date().toISOString()
        };
        csrfToken = 'demo-csrf-token-xyz';
        return Promise.resolve({ user: currentUser });
    }

    if (pathname === '/api/auth/signup') {
        let body = {};
        try { body = JSON.parse(options.body || '{}'); } catch {}
        currentUser = {
            id: Math.floor(Math.random() * 1000) + 10,
            name: body.name || "New Analyst",
            email: body.email || "user@fraudshield.io",
            role: "user",
            is_active: true,
            created_at: new Date().toISOString()
        };
        csrfToken = 'demo-csrf-token-xyz';
        return Promise.resolve({ user: currentUser });
    }

    if (pathname === '/api/auth/logout') {
        currentUser = null;
        return Promise.resolve({ message: "Signed out." });
    }

    if (pathname === '/api/dashboard') {
        const list = getActiveTransactions();
        const total = list.length;
        const fraud = list.filter(t => t.prediction === 1).length;
        const legit = total - fraud;
        const rate = total > 0 ? Number(((fraud / total) * 100).toFixed(2)) : 0;
        const recent = list.slice(0, 5);

        const counts = new Array(12).fill(0);
        list.forEach(t => {
            const d = new Date(t.transaction_time);
            if (!isNaN(d.getTime())) {
                counts[d.getMonth()]++;
            }
        });
        const monthly = CALENDAR_MONTHS.map((m, idx) => ({ month: m, total: counts[idx] }));

        return Promise.resolve({
            total_transactions: total,
            fraud_transactions: fraud,
            legitimate_transactions: legit,
            fraud_rate: rate,
            monthly,
            recent
        });
    }

    if (pathname === '/api/transactions') {
        let list = [...getActiveTransactions()];
        const search = url.searchParams.get('search');
        const pred = url.searchParams.get('prediction');
        const page = parseInt(url.searchParams.get('page') || '1', 10);
        const perPage = parseInt(url.searchParams.get('per_page') || '10', 10);

        if (search) {
            const q = search.toLowerCase();
            list = list.filter(t => 
                t.transaction_id.toLowerCase().includes(q) ||
                (t.features?.merchant_city && t.features.merchant_city.toLowerCase().includes(q)) ||
                (t.features?.merchant_category && t.features.merchant_category.toLowerCase().includes(q))
            );
        }

        if (pred !== null && pred !== '') {
            list = list.filter(t => String(t.prediction) === pred);
        }

        const total = list.length;
        const pages = Math.max(1, Math.ceil(total / perPage));
        const start = (page - 1) * perPage;
        const paginated = list.slice(start, start + perPage);

        return Promise.resolve({
            transactions: paginated,
            page,
            pages,
            per_page: perPage,
            total
        });
    }

    if (pathname.startsWith('/api/transactions/')) {
        const idStr = pathname.replace('/api/transactions/', '');
        const id = parseInt(idStr, 10);
        const list = getActiveTransactions();
        const found = list.find(t => t.id === id);
        if (found) {
            return Promise.resolve({ transaction: found });
        }
        return Promise.reject(new Error("Transaction not found."));
    }

    if (pathname === '/api/predict') {
        let payload = {};
        try { payload = JSON.parse(options.body || '{}'); } catch {}

        // Machine learning heuristic approximation of the Random Forest model
        let score = 0;
        if (payload.transaction_amount > 25000) score += 28;
        if (payload.amount_deviation > 15000) score += 25;
        if (payload.merchant_risk_score > 60) score += 20;
        if (payload.distance_from_home_km > 200) score += 18;
        if (payload.international_transaction === 1) score += 15;
        if (payload.otp_verified === 0) score += 22;
        if (payload.device_trusted === 0) score += 12;
        if (payload.card_present === 0 && payload.transaction_amount > 10000) score += 10;
        if (payload.transaction_hour >= 1 && payload.transaction_hour <= 4) score += 14;
        if (payload.previous_fraud_count > 0) score += 25;

        // Base noise & normalization
        const baseProb = Math.min(0.98, Math.max(0.015, (score / 120)));
        const isFraud = baseProb >= 0.5 ? 1 : 0;

        const activeList = getActiveTransactions();
        const newTx = {
            id: activeList.length + 1,
            transaction_id: `TXN-${20000 + activeList.length + 1}`,
            user_id: currentUser ? currentUser.id : 1,
            user_email: currentUser ? currentUser.email : "user@fraudshield.io",
            amount: payload.transaction_amount || 500,
            transaction_time: new Date().toISOString(),
            prediction: isFraud,
            fraud_probability: Number(baseProb.toFixed(4)),
            status: isFraud ? "fraud" : "legitimate",
            features: payload
        };

        activeList.unshift(newTx);
        return Promise.resolve({ transaction: newTx });
    }

    if (pathname === '/api/admin/summary') {
        const total = demoTransactionsStore.length;
        const fraud = demoTransactionsStore.filter(t => t.prediction === 1).length;
        return Promise.resolve({
            total_users: 12,
            active_users: 11,
            total_transactions: total,
            fraud_transactions: fraud,
            fraud_rate: total > 0 ? Number(((fraud / total) * 100).toFixed(2)) : 0
        });
    }

    if (pathname === '/api/admin/users') {
        return Promise.resolve({
            users: [
                { id: 1, name: "Demo Analyst", email: "demo@fraudshield.io", role: "admin", is_active: true, created_at: new Date(Date.now() - 30 * 86400000).toISOString() },
                { id: 2, name: "Security Officer", email: "security@fraudshield.io", role: "admin", is_active: true, created_at: new Date(Date.now() - 25 * 86400000).toISOString() },
                { id: 3, name: "Audit Specialist", email: "audit@fraudshield.io", role: "user", is_active: true, created_at: new Date(Date.now() - 15 * 86400000).toISOString() },
                { id: 4, name: "Risk Reviewer", email: "reviewer@fraudshield.io", role: "user", is_active: false, created_at: new Date(Date.now() - 5 * 86400000).toISOString() }
            ]
        });
    }

    if (pathname === '/api/admin/transactions') {
        return Promise.resolve({
            transactions: demoTransactionsStore.slice(0, 20)
        });
    }

    if (pathname === '/api/profile') {
        let body = {};
        try { body = JSON.parse(options.body || '{}'); } catch {}
        if (currentUser && body.name) {
            currentUser.name = body.name;
        }
        return Promise.resolve({ user: currentUser || DEMO_USER });
    }

    return Promise.resolve({});
}

// --------------------------------------------------------------------------
// Unified Core API Client
// --------------------------------------------------------------------------
async function getCsrfToken() {
    if (demoModeActive || !isBackendOnline) {
        csrfToken = 'demo-csrf-token-xyz';
        return;
    }
    try {
        const response = await fetch(`${API_BASE}/api/csrf-token`, { credentials: 'include' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not start secure session.');
        csrfToken = data.csrf_token;
    } catch (_err) {
        demoModeActive = true;
        csrfToken = 'demo-csrf-token-xyz';
    }
}

async function api(path, options = {}) {
    // If running in Demo Mode, handle through client simulation
    if (demoModeActive) {
        return handleDemoApi(path, options);
    }

    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        if (!csrfToken) await getCsrfToken();
        headers['X-CSRF-Token'] = csrfToken;
    }

    try {
        const response = await fetch(`${API_BASE}${path}`, {
            ...options,
            method,
            headers,
            credentials: 'include',
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (response.status === 401) {
                csrfToken = '';
                showSignedOut();
            }
            throw new Error(data.error || `Request failed (${response.status}).`);
        }
        return data;
    } catch (error) {
        // If fetch failed due to offline backend or network error:
        if (error.name === 'TypeError' || error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
            console.warn(`[FraudShield] Backend at ${API_BASE} is unreachable. Switching to Demo Mode.`);
            demoModeActive = true;
            isBackendOnline = false;
            updateApiStatus('demo', 'Demo Mode (API Offline)');
            showToast('Backend server is offline. Switched to interactive Demo Mode.', 'info');
            return handleDemoApi(path, options);
        }
        throw error;
    }
}

function showMessage(element, message, isError = true) {
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('error', isError);
    element.classList.toggle('success', !isError);
}

// --------------------------------------------------------------------------
// Navigation & Views
// --------------------------------------------------------------------------
function showSignedOut() {
    currentUser = null;
    $('#appShell').hidden = true;
    $('#authView').hidden = false;
    showAuthMode('login');
}

function showSignedIn(user) {
    currentUser = user;
    $('#authView').hidden = true;
    $('#appShell').hidden = false;

    const userInitial = user.name ? user.name.charAt(0).toUpperCase() : 'U';
    if ($('#userGreeting')) $('#userGreeting').textContent = user.name;
    if ($('#userAvatar')) $('#userAvatar').textContent = userInitial;
    if ($('#profileBigAvatar')) $('#profileBigAvatar').textContent = userInitial;
    if ($('#profileEmail')) $('#profileEmail').textContent = user.email || 'analyst@fraudshield.io';
    if ($('#profileName')) $('#profileName').value = user.name;

    const isAdmin = user.role === 'admin';
    $$('.admin-nav').forEach(el => el.hidden = !isAdmin);

    requestAnimationFrame(() => {
        if (window.barChart?.resize) window.barChart.resize();
        if (window.pieChart?.resize) window.pieChart.resize();
    });

    showPage('dashboard');
    loadDashboard();
}

function showAuthMode(mode) {
    const signup = mode === 'signup';
    $('#loginForm').classList.toggle('hidden', signup);
    $('#signupForm').classList.toggle('hidden', !signup);
    $$('.auth-tab').forEach(button => {
        button.classList.toggle('active', button.dataset.authMode === mode);
    });
    $('#authMessage').textContent = '';
}

function showPage(name) {
    $$('.app-page').forEach(page => {
        page.classList.toggle('active', page.dataset.page === name);
    });
    $$('.page-nav-button').forEach(button => {
        button.classList.toggle('active', button.dataset.pageTarget === name);
    });

    // Close mobile nav drawer if open
    $('#navRight')?.classList.remove('mobile-open');

    if (name === 'dashboard') {
        loadDashboard();
        requestAnimationFrame(() => {
            if (window.barChart?.resize) window.barChart.resize();
            if (window.pieChart?.resize) window.pieChart.resize();
        });
    }
    if (name === 'history') loadHistory(1);
    if (name === 'profile') loadProfile();
    if (name === 'admin' && currentUser?.role === 'admin') loadAdmin();
}

// --------------------------------------------------------------------------
// Formatting Utilities
// --------------------------------------------------------------------------
function formatCurrency(value) {
    return new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        maximumFractionDigits: 2,
    }).format(Number(value) || 0);
}

function formatDate(value) {
    return value ? new Date(value).toLocaleString('en-IN', { hour12: false }) : '';
}

function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = value == null ? '' : String(value);
    row.appendChild(cell);
    return cell;
}

function resultLabel(transaction) {
    return transaction.prediction === 1 ? 'Fraud' : 'Legitimate';
}

function renderTransactionRows(rows, tbody) {
    if (!tbody) return;
    tbody.replaceChildren();

    if (!rows || rows.length === 0) {
        const emptyRow = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.colSpan = tbody.id === 'dashboardRecentBody' ? 5 : 6;
        emptyCell.style.textAlign = 'center';
        emptyCell.style.padding = '28px';
        emptyCell.style.color = 'var(--text-muted)';
        emptyCell.textContent = isGuestDemo 
            ? 'No demo transactions found.' 
            : 'No transactions evaluated yet. Click "Fraud detection" above to test your first transaction.';
        emptyRow.appendChild(emptyCell);
        tbody.appendChild(emptyRow);
        return;
    }

    rows.forEach(transaction => {
        const row = document.createElement('tr');
        addCell(row, transaction.transaction_id);
        addCell(row, formatDate(transaction.transaction_time));
        addCell(row, formatCurrency(transaction.amount));

        if (tbody.id === 'dashboardRecentBody') {
            const badgeCell = addCell(row, '');
            const badge = document.createElement('span');
            badge.className = `badge ${transaction.prediction === 1 ? 'badge-fraud' : 'badge-legit'}`;
            badge.textContent = resultLabel(transaction);
            badgeCell.appendChild(badge);

            addCell(row, `${(transaction.fraud_probability * 100).toFixed(2)}%`);
            tbody.appendChild(row);
            return;
        }

        const badgeCell = addCell(row, '');
        const badge = document.createElement('span');
        badge.className = `badge ${transaction.prediction === 1 ? 'badge-fraud' : 'badge-legit'}`;
        badge.textContent = resultLabel(transaction);
        badgeCell.appendChild(badge);

        addCell(row, `${(transaction.fraud_probability * 100).toFixed(2)}%`);

        const detailCell = addCell(row, '');
        const detailButton = document.createElement('button');
        detailButton.className = 'nav-action';
        detailButton.type = 'button';
        detailButton.innerHTML = '<i class="fa-solid fa-eye"></i> View';
        detailButton.addEventListener('click', () => showTransactionDetail(transaction.id));
        detailCell.appendChild(detailButton);
        tbody.appendChild(row);
    });
}

// --------------------------------------------------------------------------
// Dashboard Controller
// --------------------------------------------------------------------------
async function loadDashboard() {
    try {
        const data = await api('/api/dashboard');
        if ($('.card-value')) $('.card-value').textContent = data.total_transactions ?? 0;
        if ($('.card-value1')) $('.card-value1').textContent = data.fraud_transactions ?? 0;
        if ($('.card-value2')) $('.card-value2').textContent = data.legitimate_transactions ?? 0;
        if ($('.card-value-rate')) $('.card-value-rate').textContent = `${data.fraud_rate ?? 0}%`;

        if (window.barChart) {
            window.barChart.data.labels = CALENDAR_MONTHS;
            window.barChart.data.datasets[0].data = parseMonthlyStats(data.monthly);
            window.barChart.update();
        }
        if (window.pieChart) {
            window.pieChart.data.datasets[0].data = [data.legitimate_transactions ?? 0, data.fraud_transactions ?? 0];
            window.pieChart.update();
        }
        renderTransactionRows(data.recent, $('#dashboardRecentBody'));
    } catch (error) {
        console.error('Dashboard load failed:', error);
        showToast('Dashboard data could not be loaded: ' + error.message, 'error');
    }
}

// --------------------------------------------------------------------------
// Transaction History Controller
// --------------------------------------------------------------------------
function buildHistoryQuery(page) {
    const params = new URLSearchParams({ page: String(page), per_page: '10' });
    const search = $('#historySearch')?.value.trim();
    const from = $('#historyFrom')?.value;
    const to = $('#historyTo')?.value;
    const prediction = $('#historyPrediction')?.value;
    if (search) params.set('search', search);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (prediction) params.set('prediction', prediction);
    return params;
}

async function loadHistory(page = historyPage) {
    historyPage = page;
    try {
        const data = await api(`/api/transactions?${buildHistoryQuery(page)}`);
        historyPages = Math.max(1, data.pages || 1);
        renderTransactionRows(data.transactions, $('#historyTableBody'));
        if ($('#historyPageLabel')) {
            $('#historyPageLabel').textContent = `Page ${data.page || 1} of ${historyPages} · ${data.total || 0} transactions`;
        }
        if ($('#historyPrev')) $('#historyPrev').disabled = page <= 1;
        if ($('#historyNext')) $('#historyNext').disabled = page >= historyPages;
    } catch (error) {
        console.error('Transaction history load failed:', error);
        showToast('Failed to load transaction history: ' + error.message, 'error');
    }
}

// --------------------------------------------------------------------------
// Transaction Detail Modal
// --------------------------------------------------------------------------
async function showTransactionDetail(id) {
    try {
        const data = await api(`/api/transactions/${id}`);
        const tx = data.transaction;
        const features = tx.features || {};

        if ($('#dialogTxSubtitle')) {
            $('#dialogTxSubtitle').textContent = `${tx.transaction_id} · Recorded on ${formatDate(tx.transaction_time)}`;
        }

        const structuredContainer = $('#transactionStructuredDetails');
        if (structuredContainer) {
            const isFraud = tx.prediction === 1;
            structuredContainer.innerHTML = `
                <div class="dialog-grid">
                    <div class="dialog-metric-box">
                        <span>Transaction Amount</span>
                        <strong>${formatCurrency(tx.amount)}</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Fraud Evaluation</span>
                        <strong style="color: ${isFraud ? 'var(--danger)' : 'var(--success)'}">
                            ${isFraud ? 'Fraud Detected' : 'Legitimate'} (${(tx.fraud_probability * 100).toFixed(2)}%)
                        </strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Merchant City</span>
                        <strong>${features.merchant_city || 'N/A'}</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Category</span>
                        <strong>${features.merchant_category || 'N/A'}</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Channel / Payment</span>
                        <strong>${features.transaction_channel || 'N/A'} · ${features.payment_method || 'N/A'}</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Device & Card</span>
                        <strong>${features.device_type || 'N/A'} (${features.card_type || 'N/A'})</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Risk Score</span>
                        <strong>${features.merchant_risk_score ?? 'N/A'}/100</strong>
                    </div>
                    <div class="dialog-metric-box">
                        <span>Security Signals</span>
                        <strong>OTP: ${features.otp_verified ? 'Yes' : 'No'} | Match: ${features.billing_shipping_match ? 'Yes' : 'No'}</strong>
                    </div>
                </div>
            `;
        }

        if ($('#transactionDetails')) {
            $('#transactionDetails').textContent = JSON.stringify(tx, null, 2);
        }

        const dialog = $('#transactionDialog');
        if (dialog?.showModal) {
            dialog.showModal();
        }
    } catch (error) {
        showToast('Error opening details: ' + error.message, 'error');
    }
}

// --------------------------------------------------------------------------
// Profile Controller
// --------------------------------------------------------------------------
async function loadProfile() {
    try {
        const data = await api('/api/auth/me');
        currentUser = data.user;
        if ($('#profileName')) $('#profileName').value = data.user.name;
        if ($('#profileEmail')) $('#profileEmail').textContent = data.user.email;
        if ($('#profileBigAvatar')) $('#profileBigAvatar').textContent = data.user.name?.charAt(0).toUpperCase() || 'U';
    } catch (error) {
        console.error('Profile load failed:', error);
    }
}

// --------------------------------------------------------------------------
// Admin Controller
// --------------------------------------------------------------------------
async function loadAdmin() {
    try {
        const transactionParams = new URLSearchParams({ page: '1', per_page: '25' });
        const predVal = $('#adminPrediction')?.value;
        if (predVal) transactionParams.set('prediction', predVal);

        const searchVal = encodeURIComponent($('#adminUserSearch')?.value.trim() || '');
        const [summary, userData, txData] = await Promise.all([
            api('/api/admin/summary'),
            api(`/api/admin/users?search=${searchVal}`),
            api(`/api/admin/transactions?${transactionParams}`),
        ]);

        const statsContainer = $('#adminStats');
        if (statsContainer) {
            statsContainer.replaceChildren();
            [
                ['Total Users', summary.total_users],
                ['Active Users', summary.active_users],
                ['Transactions', summary.total_transactions],
                ['Fraud Blocked', summary.fraud_transactions],
                ['Risk Rate', `${summary.fraud_rate}%`],
            ].forEach(([label, value]) => {
                const card = document.createElement('div');
                card.className = 'admin-stat';
                const title = document.createElement('span');
                title.textContent = label;
                const metric = document.createElement('strong');
                metric.textContent = value;
                card.append(title, metric);
                statsContainer.appendChild(card);
            });
        }

        const usersBody = $('#adminUsersBody');
        if (usersBody) {
            usersBody.replaceChildren();
            (userData.users || []).forEach(user => {
                const row = document.createElement('tr');
                addCell(row, user.name);
                addCell(row, user.email);
                addCell(row, user.role);
                addCell(row, user.is_active ? 'Active' : 'Inactive');
                addCell(row, formatDate(user.created_at));
                const action = addCell(row, '');
                if (user.role !== 'admin') {
                    const button = document.createElement('button');
                    button.className = 'nav-action';
                    button.type = 'button';
                    button.textContent = user.is_active ? 'Deactivate' : 'Activate';
                    button.addEventListener('click', () => setUserActive(user.id, !user.is_active));
                    action.appendChild(button);
                }
                usersBody.appendChild(row);
            });
        }

        const txBody = $('#adminTransactionsBody');
        if (txBody) {
            txBody.replaceChildren();
            (txData.transactions || []).forEach(tx => {
                const row = document.createElement('tr');
                addCell(row, tx.transaction_id);
                addCell(row, tx.user_email || tx.user_id);
                addCell(row, formatCurrency(tx.amount));
                addCell(row, resultLabel(tx));
                addCell(row, `${(tx.fraud_probability * 100).toFixed(2)}%`);
                addCell(row, formatDate(tx.transaction_time));
                txBody.appendChild(row);
            });
        }
    } catch (error) {
        console.error('Admin dashboard load failed:', error);
    }
}

async function setUserActive(userId, isActive) {
    try {
        await api(`/api/admin/users/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify({ is_active: isActive }),
        });
        showToast(`User status updated.`, 'success');
        await loadAdmin();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// --------------------------------------------------------------------------
// Transaction Payload Extractor
// --------------------------------------------------------------------------
function getTransactionPayload() {
    return {
        transaction_amount: Number($('#transactionAmount')?.value) || 0,
        transaction_hour: Number($('#hourSlider')?.value) || 12,
        transaction_frequency_24h: Number($('#transactionFrequency')?.value) || 1,
        avg_transaction_amount_30d: Number($('#avgTransactionAmount')?.value) || 1000,
        amount_deviation: Number($('#amountDeviation')?.value) || 0,
        distance_from_home_km: Number($('#distanceFromHome')?.value) || 5,
        previous_fraud_count: Number($('#previousFraudCount')?.value) || 0,
        account_age_days: 30,
        merchant_risk_score: Number($('#riskSlider')?.value) || 20,
        international_transaction: Number($('#internationalTransaction')?.checked ? 1 : 0),
        card_present: Number($('#cardPresent')?.checked ? 1 : 0),
        otp_verified: Number($('#otpVerified')?.checked ? 1 : 0),
        billing_shipping_match: Number($('#billingShippingMatch')?.checked ? 1 : 0),
        device_trusted: Number($('#deviceTrusted')?.checked ? 1 : 0),
        merchant_category: $('#merchantCategory')?.value || 'Travel',
        merchant_city: $('#merchantCity')?.value || 'Mumbai',
        transaction_channel: $('#transactionChannel')?.value || 'Online',
        payment_method: $('#paymentMethod')?.value || 'Credit Card',
        card_type: $('#cardType')?.value || 'Visa',
        device_type: $('#deviceType')?.value || 'Android',
    };
}

// --------------------------------------------------------------------------
// Input Controls & Steppers
// --------------------------------------------------------------------------
function configureNumberControls() {
    document.querySelectorAll('.number-input-container').forEach(container => {
        const input = container.querySelector('input[type="number"]');
        const controls = container.querySelectorAll('.controls span');
        if (!input || controls.length < 2) return;
        controls[0].addEventListener('click', () => {
            input.stepDown();
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        controls[1].addEventListener('click', () => {
            input.stepUp();
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
    });
}

function loadPreset(isFraud) {
    if (isFraud) {
        // High-risk anomaly preset
        $('#transactionAmount').value = "85000.00";
        $('#hourSlider').value = "3";
        $('#hourValue').textContent = "03:00";
        $('#transactionFrequency').value = "14";
        $('#avgTransactionAmount').value = "2500.00";
        $('#amountDeviation').value = "82500.00";
        $('#distanceFromHome').value = "850.00";
        $('#previousFraudCount').value = "2";
        $('#riskSlider').value = "92";
        $('#riskValue').textContent = "92.00";
        $('#merchantCategory').value = "Electronics";
        $('#merchantCity').value = "Delhi";
        $('#transactionChannel').value = "Online";
        $('#paymentMethod').value = "Credit Card";
        $('#cardType').value = "Amex";
        $('#deviceType').value = "Windows";
        $('#internationalTransaction').checked = true;
        $('#cardPresent').checked = false;
        $('#otpVerified').checked = false;
        $('#billingShippingMatch').checked = false;
        $('#deviceTrusted').checked = false;
        showToast('Loaded high-risk transaction preset.', 'info');
    } else {
        // Legitimate standard preset
        $('#transactionAmount').value = "450.00";
        $('#hourSlider').value = "14";
        $('#hourValue').textContent = "14:00";
        $('#transactionFrequency').value = "1";
        $('#avgTransactionAmount').value = "1200.00";
        $('#amountDeviation').value = "-750.00";
        $('#distanceFromHome').value = "4.00";
        $('#previousFraudCount').value = "0";
        $('#riskSlider').value = "15";
        $('#riskValue').textContent = "15.00";
        $('#merchantCategory').value = "Grocery";
        $('#merchantCity').value = "Mumbai";
        $('#transactionChannel').value = "POS";
        $('#paymentMethod').value = "Credit Card";
        $('#cardType').value = "Visa";
        $('#deviceType').value = "Android";
        $('#internationalTransaction').checked = false;
        $('#cardPresent').checked = true;
        $('#otpVerified').checked = true;
        $('#billingShippingMatch').checked = true;
        $('#deviceTrusted').checked = true;
        showToast('Loaded standard legitimate transaction preset.', 'info');
    }
}

// --------------------------------------------------------------------------
// Application Lifecycle
// --------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
    configureNumberControls();

    // Slider Listeners
    $('#hourSlider')?.addEventListener('input', event => {
        const val = event.target.value.padStart(2, '0');
        if ($('#hourValue')) $('#hourValue').textContent = `${val}:00`;
    });
    $('#riskSlider')?.addEventListener('input', event => {
        if ($('#riskValue')) $('#riskValue').textContent = Number(event.target.value).toFixed(2);
    });

    // Preset Buttons
    $('#presetLegitBtn')?.addEventListener('click', () => loadPreset(false));
    $('#presetFraudBtn')?.addEventListener('click', () => loadPreset(true));

    // Auth & Nav Buttons
    $$('[data-auth-mode]').forEach(button => {
        button.addEventListener('click', () => showAuthMode(button.dataset.authMode));
    });
    $$('[data-page-target]').forEach(button => {
        button.addEventListener('click', () => showPage(button.dataset.pageTarget));
    });

    // Mobile Navigation Drawer Toggle
    $('#mobileMenuBtn')?.addEventListener('click', () => {
        $('#navRight')?.classList.toggle('mobile-open');
    });

    // Status Pill Interactive Click (Check/Retry)
    $('#apiStatusBadge')?.addEventListener('click', async () => {
        updateApiStatus('checking', 'Connecting...');
        const online = await checkBackendHealth();
        if (online) {
            showToast(`Connected to live Flask backend (${API_BASE}).`, 'success');
            await loadDashboard();
        } else {
            showToast(`Backend is offline at ${API_BASE}. Running in interactive Demo Mode. Start backend with: python backend/app.py`, 'info', 6000);
        }
    });

    // Profile & Sign out
    $('#profileNav')?.addEventListener('click', () => showPage('profile'));
    $('#logoutButton')?.addEventListener('click', async () => {
        try {
            await api('/api/auth/logout', { method: 'POST' });
        } catch {}
        csrfToken = '';
        currentUser = null;
        showSignedOut();
        showToast('You have been signed out.', 'info');
    });

    // Login Form Submit
    $('#loginForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const submitBtn = event.currentTarget.querySelector('button[type="submit"]');
        const origText = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Signing in...';

        try {
            const data = await api('/api/auth/login', {
                method: 'POST',
                body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
            });
            await getCsrfToken();
            showMessage($('#authMessage'), '');
            showSignedIn(data.user);
            showToast(`Welcome back, ${data.user.name}!`, 'success');
        } catch (error) {
            showMessage($('#authMessage'), error.message);
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = origText;
        }
    });

    // Signup Form Submit
    $('#signupForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const password = form.get('password');
        if (password !== form.get('confirm_password')) {
            showMessage($('#authMessage'), 'Passwords do not match.');
            return;
        }

        const submitBtn = event.currentTarget.querySelector('button[type="submit"]');
        const origText = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating account...';

        try {
            const data = await api('/api/auth/signup', {
                method: 'POST',
                body: JSON.stringify({ name: form.get('name'), email: form.get('email'), password }),
            });
            await getCsrfToken();
            showSignedIn(data.user);
            showToast(`Account created successfully!`, 'success');
        } catch (error) {
            showMessage($('#authMessage'), error.message);
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = origText;
        }
    });

    // Prediction Form Predict Button
    ($('#predictBtn') || $('.predict-btn'))?.addEventListener('click', async event => {
        const button = event.currentTarget;
        const original = button.innerHTML;
        button.disabled = true;
        button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Evaluating risk model...';

        try {
            const data = await api('/api/predict', {
                method: 'POST',
                body: JSON.stringify(getTransactionPayload()),
            });

            const tx = data.transaction;
            const fraud = tx.prediction === 1;
            const probPct = (tx.fraud_probability * 100).toFixed(1);

            const resultBox = $('#predictionResult');
            if (resultBox) {
                resultBox.className = `result-box show ${fraud ? 'fraud' : 'legit'}`;
            }
            if ($('#resultIcon')) {
                $('#resultIcon').className = fraud ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-check-circle';
            }
            if ($('#resultStatus')) {
                $('#resultStatus').textContent = fraud ? 'High Fraud Risk Detected' : 'Transaction Legitimate';
            }
            if ($('#fraudProbability')) {
                $('#fraudProbability').textContent = `${probPct}% Risk Score`;
            }
            if ($('#resultMessage')) {
                $('#resultMessage').textContent = fraud 
                    ? `Warning: ML model flagged this transaction as potentially fraudulent (${probPct}% probability). Recommended action: Hold for verification.` 
                    : `Transaction parameters are consistent with legitimate baseline behavior (${probPct}% probability).`;
            }
            if ($('#riskBarFill')) {
                $('#riskBarFill').style.width = `${Math.min(100, Math.max(3, Number(probPct)))}%`;
            }

            showToast(fraud ? 'Alert: High fraud risk flagged!' : 'Analysis complete: Transaction looks legitimate.', fraud ? 'error' : 'success');

            // Refresh dashboard in background
            loadDashboard();
        } catch (error) {
            showToast('Prediction error: ' + error.message, 'error');
        } finally {
            button.disabled = false;
            button.innerHTML = original;
        }
    });

    // History Filters & Pagination
    $('#filterHistory')?.addEventListener('click', () => loadHistory(1));
    $('#historyPrev')?.addEventListener('click', () => loadHistory(Math.max(1, historyPage - 1)));
    $('#historyNext')?.addEventListener('click', () => loadHistory(Math.min(historyPages, historyPage + 1)));

    // CSV Download
    $('#downloadCSV')?.addEventListener('click', async () => {
        try {
            if (demoModeActive) {
                // Generate CSV on the fly in demo mode
                const headers = ["transaction_id", "date", "amount", "prediction", "fraud_probability", "status"];
                const rows = demoTransactionsStore.map(t => 
                    [t.transaction_id, t.transaction_time, t.amount, t.prediction, t.fraud_probability, t.status].join(',')
                );
                const csvContent = [headers.join(','), ...rows].join('\n');
                const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = 'fraud_transactions_report.csv';
                link.click();
                URL.revokeObjectURL(link.href);
                showToast('CSV downloaded successfully.', 'success');
                return;
            }

            const response = await fetch(`${API_BASE}/api/transactions/export.csv`, { credentials: 'include' });
            if (!response.ok) throw new Error('CSV export failed.');
            const blob = await response.blob();
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = 'my_fraud_transactions.csv';
            link.click();
            URL.revokeObjectURL(link.href);
            showToast('CSV export downloaded.', 'success');
        } catch (error) {
            showToast(error.message, 'error');
        }
    });

    // Close Dialog
    $('#closeTransactionDialog')?.addEventListener('click', () => $('#transactionDialog')?.close());

    // Profile Form Submit
    $('#profileForm')?.addEventListener('submit', async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const nameVal = form.get('name')?.toString().trim();
        if (!nameVal) {
            showMessage($('#profileMessage'), 'Please enter a valid name.');
            return;
        }
        const body = { name: nameVal };

        try {
            const data = await api('/api/profile', { method: 'PATCH', body: JSON.stringify(body) });
            currentUser = data.user;
            if ($('#userGreeting')) $('#userGreeting').textContent = data.user.name;
            if ($('#userAvatar')) $('#userAvatar').textContent = data.user.name?.charAt(0).toUpperCase() || 'U';
            showMessage($('#profileMessage'), 'Profile updated successfully.', false);
            showToast('Profile changes saved.', 'success');
        } catch (error) {
            showMessage($('#profileMessage'), error.message);
        }
    });

    // Admin Search Debouncing
    $('#adminUserSearch')?.addEventListener('input', () => {
        clearTimeout(window.adminSearchTimer);
        window.adminSearchTimer = setTimeout(loadAdmin, 250);
    });
    $('#adminPrediction')?.addEventListener('change', loadAdmin);

    // Initial Startup & Session Discovery
    const backendIsUp = await checkBackendHealth();
    if (backendIsUp) {
        try {
            await getCsrfToken();
            const data = await api('/api/auth/me');
            showSignedIn(data.user);
        } catch (_error) {
            showSignedOut();
        }
    } else {
        // Backend offline -> default to clean auth screen with one-click Demo access
        showSignedOut();
    }
});
