var flowStorage = typeof flowStorage !== 'undefined' ? flowStorage : (typeof localStorage !== 'undefined' ? localStorage : null);
/* Read available bank updates while Flow is visible. Never force a bank refresh. */
let bankRefreshing = false;
const bankDisconnectingIds = new Set();
const bankSyncRequests = new Map();
const bankCheckInterval = 60 * 1000;
const bankPullInterval = 15 * 60 * 1000;
let bankAutoOwner = '', bankRetryAt = 0, bankFailureCount = 0, bankLastReturn = 0;
let bankReturnChecking = false;
let bankSyncState = { phase: 'idle', message: '' };

async function bankRequest(action, values = {}) {
    if (typeof flowBankRecoveryPaused !== 'undefined' && flowBankRecoveryPaused) {
        throw new Error('Bank updates are paused while we restore your saved connection.');
    }
    const requestOwner=flowStorage.getItem('flow_user_id'), startedAt=Date.now();
    const controller = new AbortController();
    const deadline = ['sync','recovery-preview'].includes(action) ? 90000 : 20000;
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
        controller.abort(); reject(new Error('Bank check took too long. Flow will try again.'));
    }, deadline); });
    let result;
    try {
        result = await Promise.race([getFlowClient().functions.invoke("plaid", {
            body: { action: action, ...values }, signal: controller.signal, timeout: deadline
        }), timeout]);
    if (!bankOwnerIsCurrent(requestOwner)) throw new Error('Your signed-in account changed.');

    if (result.error) {
        let message = result.error.message || "Could not reach your bank.";
        let needsReconnect = false;

        try {
            const details = await Promise.race([result.error.context?.json(), timeout]);

            if (typeof details?.error === "string") message = details.error;
            needsReconnect = details?.needs_reconnect === true;
        } catch (_error) {
            // use the message we already have
        }

        const error = new Error(message);
        error.needsReconnect = needsReconnect;
        throw error;
    }

    if (result.data.error) {
        const error = new Error(result.data.error);
        error.needsReconnect = result.data.needs_reconnect === true;
        throw error;
    }

    if (['sync','recovery-preview'].includes(action)) validateBankSnapshot(result.data);
    if(action==='connections' && typeof rememberBankFeedConnections==='function') rememberBankFeedConnections(result.data.connections,requestOwner,startedAt);
    return result.data;
    } finally { clearTimeout(timer); }
}


function showBankSyncStatus(phase, message) {
    const phaseChanged = bankSyncState.phase !== phase;
    bankSyncState = { phase, message };
    if (phaseChanged) document.dispatchEvent(new Event('flow-bank-status-updated'));
    if (!document.body) return;
    let panel = document.querySelector('#flow-bank-sync');
    const owner = flowStorage.getItem('flow_user_id');
    if (!owner || !getFlowClient()) { if (panel) panel.hidden = true; return; }
    if (!panel) {
        const main = document.querySelector('.main'); if (!main) return;
        panel = document.createElement('section'); panel.id = 'flow-bank-sync'; panel.className = 'bank-sync-banner';
        panel.innerHTML = '<button type="button" class="bank-feed-summary" data-bank-feed-open aria-label="Bank update details"><span class="bank-feed-dot" aria-hidden="true"></span><span id="flow-bank-sync-status" role="status" aria-live="polite"></span><span aria-hidden="true">›</span></button>';
        const toolbar = main.querySelector('.app-toolbar'); if (toolbar) toolbar.after(panel); else main.prepend(panel);
    }
    panel.hidden = phase === 'none'; panel.dataset.phase = phase;
    const rows=typeof loadBankFeedStatus==='function'?loadBankFeedStatus(owner):[];
    const summary=typeof bankFeedSummary==='function'?bankFeedSummary(rows,phase,loadBankTransactionDates()):null;
    panel.querySelector('#flow-bank-sync-status').textContent = summary?.title || message;
    panel.querySelector('#flow-bank-sync-status').setAttribute('aria-live',['error','reconnect','signin'].includes(phase)?'polite':'off');
    panel.dataset.feedKind=summary?.kind || phase;
}
function validBankCheckTime(value) {
    const time = Number(value); return Number.isFinite(time) && time > 0 && time <= Date.now() + 5000 ? time : 0;
}
function bankCheckLabel(owner) {
    const time = validBankCheckTime(flowStorage.getItem(`flow_bank_checked_at_${owner}`));
    return time ? `Auto sync on · checked for bank updates ${new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. New activity may arrive later.` : 'Auto sync on · waiting to check available bank updates.';
}
function bankOwnerIsCurrent(owner) {
    return Boolean(owner && flowStorage.getItem('flow_user_id') === owner);
}
async function syncBankConnection(connectionId) {
    const owner = flowStorage.getItem('flow_user_id');
    if (!owner || !getFlowClient()) throw new Error('Sign in to update your bank.');
    const key = owner + '|' + connectionId;
    if (bankSyncRequests.has(key)) return bankSyncRequests.get(key);
    const request = (async () => {
        const result = await bankRequest('sync', { connection_id: connectionId });
        if (result.recovery_required) throw new Error('Finish the bank recovery preview in Account first.');
        if (!bankOwnerIsCurrent(owner)) throw new Error('Your signed-in account changed. Reopen Flow before syncing.');
        if (bankDisconnectingIds.has(connectionId)) return { ...result, changed: false };
        const current = getFlowSnapshot().transactions;
        const rules = JSON.parse(flowStorage.getItem('categoryRules') || '[]');
        let merged = mergeBankSnapshot(current, connectionId, result.transactions, rules);
        if (typeof reconcileTransferRecords === 'function' && typeof loadBankAccounts === 'function') {
            const accounts = loadBankAccounts();
            if (!merged.some(t => t.transferPair && !transferAccount(t, accounts))) merged = reconcileTransferRecords(merged, accounts);
        }
        const changed = JSON.stringify(current) !== JSON.stringify(merged);
        if (changed) {
            flowStorage.setItem('transactions', JSON.stringify(merged));
            if (typeof refreshFlowDataViews === 'function') refreshFlowDataViews();
            else document.dispatchEvent(new Event('flow-transaction-view-refresh'));
            await flowDataChanged();
        }
        if (!bankOwnerIsCurrent(owner)) return { changed: false };
        if (!bankDisconnectingIds.has(connectionId)) flowStorage.setItem(`flow_bank_applied_at_${owner}_${connectionId}`, String(Date.parse(result.last_synced_at) || Date.now()));
        if(typeof markBankFeedApplied==='function') markBankFeedApplied(connectionId,result.transaction_status,owner);
        if (changed) document.dispatchEvent(new CustomEvent('flow-bank-updated', { detail: { changed: true } }));
        return { ...result, changed };
    })();
    bankSyncRequests.set(key, request);
    try { return await request; } finally { bankSyncRequests.delete(key); }
}
async function updateBanksAutomatically(options = {}) {
    if (typeof flowBankRecoveryPaused !== 'undefined' && flowBankRecoveryPaused) {
        showBankSyncStatus('recovery', 'Bank updates are paused during account recovery.'); return;
    }
    const owner = flowStorage.getItem('flow_user_id'), client = getFlowClient();
    if (!owner || !client) { showBankSyncStatus('none', ''); return; }
    if (document.hidden || bankRefreshing || typeof flowSyncing !== 'undefined' && flowSyncing) return;
    if (!navigator.onLine) { showBankSyncStatus('offline', 'Offline · bank updates will resume when you reconnect.'); return; }
    if (flowStorage.getItem('flow_pending') === '1') { showBankSyncStatus('waiting', 'Bank updates will resume after your changes are saved.'); return; }
    if (bankAutoOwner !== owner) { bankAutoOwner = owner; bankFailureCount = 0; bankRetryAt = 0; }
    const checkedAt = validBankCheckTime(flowStorage.getItem(`flow_bank_checked_at_${owner}`));
    const attemptedAt = validBankCheckTime(flowStorage.getItem(`flow_bank_attempted_at_${owner}`));
    const minimum = options.force ? 10 * 1000 : bankCheckInterval;
    if (['idle', 'none', 'waiting', 'offline'].includes(bankSyncState.phase) && checkedAt && flowStorage.getItem(`flow_bank_connections_present_${owner}`) === '1') showBankSyncStatus('ready', bankCheckLabel(owner));
    if (Date.now() - Math.max(checkedAt, attemptedAt) < minimum || !options.force && Date.now() < bankRetryAt) return;
    bankRefreshing = true; let failed = false, reconnect = false;
    flowStorage.setItem(`flow_bank_attempted_at_${owner}`, String(Date.now()));
    showBankSyncStatus('checking', 'Checking for available bank updates…');
    try {
        const user = await client.auth.getUser();
        if (!bankOwnerIsCurrent(owner)) return;
        if (user.error || user.data.user?.id !== owner) { showBankSyncStatus('signin', 'Sign in again from Account to resume bank updates.'); return; }
        const data = await bankRequest('connections');
        if (!bankOwnerIsCurrent(owner)) return;
        if (!Array.isArray(data.connections)) throw new Error('Bank connections are unavailable.');
        flowStorage.setItem(`flow_bank_connections_present_${owner}`, data.connections.length ? '1' : '0');
        if (!data.connections.length) { showBankSyncStatus(data.recovery_mode ? 'recovery' : 'none', data.recovery_mode ? 'Restore bank updates in Account.' : ''); flowStorage.setItem(`flow_bank_checked_at_${owner}`, String(Date.now())); return; }
        if (data.connections.some(c => c.recovery_required)) {
            showBankSyncStatus('recovery', 'Finish restoring bank updates in Account.');
            document.dispatchEvent(new Event('flow-bank-recovery-pending'));
            return;
        }
        for (const connection of data.connections) {
            if (!bankOwnerIsCurrent(owner) || flowStorage.getItem('flow_pending') === '1') return;
            if (connection.needs_reconnect) { reconnect = true; continue; }
            const lastSync = Date.parse(connection.last_synced_at || '') || 0;
            const appliedAt = validBankCheckTime(flowStorage.getItem(`flow_bank_applied_at_${owner}_${connection.id}`));
            const lastPull = validBankCheckTime(sessionStorage.getItem(`flow_bank_pulled_at_${owner}_${connection.id}`));
            const newerFeed=typeof bankFeedNeedsImport==='function'&&bankFeedNeedsImport(connection.id,owner);
            if (!options.force && !newerFeed && appliedAt && lastSync <= appliedAt && Date.now() - Math.max(lastSync, lastPull) < bankPullInterval) continue;
            try {
                await syncBankConnection(connection.id);
                if (!bankOwnerIsCurrent(owner)) return;
                sessionStorage.setItem(`flow_bank_pulled_at_${owner}_${connection.id}`, String(Date.now()));
            } catch (error) { failed = true; reconnect = reconnect || error.needsReconnect === true; }
        }
        if (!bankOwnerIsCurrent(owner)) return;
        if (!failed) {
            flowStorage.setItem(`flow_bank_checked_at_${owner}`, String(Date.now()));
            sessionStorage.setItem(`flow_bank_checked_at_${owner}`, String(Date.now()));
            bankFailureCount = 0; bankRetryAt = 0;
        } else { bankFailureCount++; bankRetryAt = Date.now() + Math.min(bankPullInterval, bankCheckInterval * 2 ** Math.min(bankFailureCount - 1, 4)); }
        document.dispatchEvent(new Event('flow-bank-updated'));
        showBankSyncStatus(reconnect ? 'reconnect' : failed ? 'error' : 'ready', reconnect ? 'A bank needs attention. Open Account to reconnect it.' : failed ? 'Could not check every bank. Flow will retry automatically, or choose Check now.' : bankCheckLabel(owner));
    } catch (_) {
        if (!bankOwnerIsCurrent(owner)) return;
        bankFailureCount++; bankRetryAt = Date.now() + Math.min(bankPullInterval, bankCheckInterval * 2 ** Math.min(bankFailureCount - 1, 4));
        showBankSyncStatus('error', 'Could not check your bank. Flow will retry automatically, or choose Check now.');
    } finally {
        bankRefreshing = false;
        if (!bankOwnerIsCurrent(owner)) showBankSyncStatus('none', '');
        else if (bankSyncState.phase === 'checking' && flowStorage.getItem('flow_pending') === '1') showBankSyncStatus('waiting', 'Bank updates will resume after your changes are saved.');
    }
}
async function checkBanksOnReturn(force = false) {
    if (bankReturnChecking) return;
    if (document.hidden || !flowStorage.getItem('flow_user_id') || !getFlowClient()) { if (!flowStorage.getItem('flow_user_id')) showBankSyncStatus('none', ''); return; }
    if (!navigator.onLine) { showBankSyncStatus('offline', 'Offline · bank updates will resume when you reconnect.'); return; }
    if (!force && Date.now() - bankLastReturn < 1000) return;
    bankLastReturn = Date.now();
    bankReturnChecking = true;
    try {
        if (typeof flowSync === 'function' && await flowSync() !== true) {
            showBankSyncStatus('waiting', 'Waiting for cloud sync. Check Account if your changes cannot save.'); return;
        }
        await updateBanksAutomatically({ force });
    } finally { bankReturnChecking = false; }
}
function scheduleBankCheck() {
    setTimeout(async () => { try { await checkBanksOnReturn(); } finally { scheduleBankCheck(); } }, bankCheckInterval);
}
document.addEventListener('flow-cloud-ready', () => { if (!bankReturnChecking) updateBanksAutomatically(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBanksOnReturn(); });
window.addEventListener('focus', () => checkBanksOnReturn());
window.addEventListener('online', () => checkBanksOnReturn());
window.addEventListener('offline', () => showBankSyncStatus('offline', 'Offline · bank updates will resume when you reconnect.'));
window.addEventListener('storage', event => {
    if (event.key === 'flow_user_id') { bankAutoOwner = ''; showBankSyncStatus('none', ''); return; }
    if (!flowStorage.getItem('flow_user_id')) return;
    if (['transactions', 'bankAccounts', 'flowPlanning', 'budgets', 'budgetsByMonth', 'categoryRules'].includes(event.key) && typeof refreshFlowDataViews === 'function') refreshFlowDataViews();
    if (event.key === `flow_bank_feed:${flowStorage.getItem('flow_user_id')}`) { showBankSyncStatus(bankSyncState.phase,bankSyncState.message); return; }
    if (event.key === `flow_bank_checked_at_${flowStorage.getItem('flow_user_id')}`) showBankSyncStatus('ready', bankCheckLabel(flowStorage.getItem('flow_user_id')));
});
scheduleBankCheck();
