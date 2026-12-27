const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || "";

function hasConfig() {
    return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

async function sbRequest(path, { method = "GET", body = null, prefer = "" } = {}) {
    const headers = {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json"
    };
    if (prefer) headers.Prefer = prefer;

    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });

    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_e) { json = null; }

    if (!res.ok) {
        const msg = (json && (json.message || json.error || json.hint)) || text || `HTTP ${res.status}`;
        throw new Error(`Supabase ${method} ${path} lỗi: ${msg}`);
    }
    return json;
}

async function getActiveAccounts(ownerId = "") {
    const ownerFilter = ownerId ? `&owner_id=eq.${encodeURIComponent(ownerId)}` : "";
    const rows = await sbRequest(`game_accounts?is_active=eq.true${ownerFilter}&select=*&order=created_at.asc`);
    return Array.isArray(rows) ? rows : [];
}

async function getAccountById(accountId) {
    if (!accountId) return null;
    const rows = await sbRequest(`game_accounts?id=eq.${encodeURIComponent(accountId)}&select=*`);
    return (Array.isArray(rows) && rows[0]) ? rows[0] : null;
}

async function updateAccountSnapshot(accountId, snapshot) {
    if (!hasConfig() || !accountId) return;
    const body = {
        ...snapshot,
        last_checked_at: new Date().toISOString()
    };
    const optionalCols = [
        "last_heros",
        "last_arena_stats",
        "last_gold",
        "last_gold_bought",
        "last_gold_max_buy",
        "last_daily_events",
        "last_sp_max",
        "last_team_lv",
        "last_team_exp",
        "last_team_max_exp",
        "last_arena_top20",
        "last_battle_state",
        "last_lucky_spin"
    ];
    let attemptBody = { ...body };

    for (let tries = 0; tries <= optionalCols.length; tries++) {
        try {
            await sbRequest(`game_accounts?id=eq.${encodeURIComponent(accountId)}`, {
                method: "PATCH",
                body: attemptBody
            });
            return;
        } catch (err) {
            const msg = String(err.message || "");
            const missingCol = optionalCols.find((c) => attemptBody[c] !== undefined && msg.includes(c));
            if (missingCol) {
                delete attemptBody[missingCol];
                console.log(`[SB-WARN] Cột ${missingCol} chưa tồn tại trên Supabase -> Tạm bỏ qua và lưu các trường còn lại.`);
                continue;
            }
            console.log(`[SB-WARN] Không thể cập nhật snapshot cho account ${accountId}: ${msg}`);
            return;
        }
    }
}

async function replaceArenaTop20Entries(accountId, mode, entries) {
    if (!hasConfig() || !accountId || !mode) return;
    try {
        await sbRequest(
            `arena_top20_entries?account_id=eq.${encodeURIComponent(accountId)}&mode=eq.${encodeURIComponent(mode)}`,
            { method: "DELETE" }
        );
        if (Array.isArray(entries) && entries.length > 0) {
            await sbRequest("arena_top20_entries", {
                method: "POST",
                prefer: "return=minimal",
                body: entries
            });
        }
    } catch (err) {
        console.log(`[SB-WARN] Không thể ghi arena_top20_entries (${mode}): ${err.message}`);
    }
}

async function getFragmentCatalogMap() {
    const rows = await sbRequest("fragment_catalog?select=*");
    const map = Object.create(null);
    for (const c of (rows || [])) {
        map[Number(c.id)] = c;
    }
    return map;
}

async function getHuntTargets(accountId) {
    const rows = await sbRequest(`hunt_targets?account_id=eq.${encodeURIComponent(accountId)}&select=*&order=sort_order.asc,updated_at.asc,fragment_id.asc`);
    return Array.isArray(rows) ? rows : [];
}

async function getDefaultFragments(accountId) {
    const rows = await sbRequest(`default_fragments?account_id=eq.${encodeURIComponent(accountId)}&select=*&order=sort_order.asc,created_at.asc`);
    return Array.isArray(rows) ? rows : [];
}

async function updateTargetQty(targetId, currentQty) {
    if (!hasConfig() || !targetId) return;
    try {
        await sbRequest(`hunt_targets?id=eq.${encodeURIComponent(targetId)}`, {
            method: "PATCH",
            body: {
                current_qty: Math.max(0, Number(currentQty) || 0),
                updated_at: new Date().toISOString()
            }
        });
    } catch (err) {
        console.log(`[SB-WARN] Không thể cập nhật tiến độ mục tiêu ${targetId}: ${err.message}`);
    }
}

async function updateUpgradeHeroQueue(accountId, queue) {
    if (!hasConfig() || !accountId) return;
    try {
        await sbRequest(`game_accounts?id=eq.${encodeURIComponent(accountId)}`, {
            method: "PATCH",
            body: {
                upgrade_hero_queue: Array.isArray(queue) ? queue : []
            }
        });
    } catch (err) {
        console.log(`[SB-WARN] Không thể cập nhật upgrade_hero_queue cho account ${accountId}: ${err.message}`);
    }
}

async function insertRunLog(payload) {
    if (!hasConfig()) return;
    try {
        await sbRequest("run_logs", { method: "POST", body: payload });
    } catch (err) {
        console.log(`[SB-WARN] Không thể ghi run_logs: ${err.message}`);
    }
}

async function upsertAppSetting(key, value) {
    if (!hasConfig() || !key) return;
    try {
        await sbRequest("app_settings?on_conflict=key", {
            method: "POST",
            prefer: "resolution=merge-duplicates",
            body: {
                key: String(key),
                value: typeof value === "string" ? value : JSON.stringify(value),
                updated_at: new Date().toISOString()
            }
        });
    } catch (err) {
        console.log(`[SB-WARN] Không thể lưu app_settings (${key}): ${err.message}`);
    }
}

async function getAppSettingsByPrefix(prefix = "") {
    if (!hasConfig()) return Object.create(null);
    try {
        const filter = prefix ? `key=like.${encodeURIComponent(prefix)}*&` : "";
        const rows = await sbRequest(`app_settings?${filter}select=key,value,updated_at`);
        const out = Object.create(null);
        for (const r of (Array.isArray(rows) ? rows : [])) {
            if (!r || !r.key) continue;
            let val = r.value;
            if (typeof val === "string") {
                try { val = JSON.parse(val); } catch (_e) {}
            }
            out[String(r.key)] = val;
        }
        return out;
    } catch (err) {
        console.log(`[SB-WARN] Không thể đọc app_settings (${prefix}): ${err.message}`);
        return Object.create(null);
    }
}

module.exports = {
    hasConfig,
    getActiveAccounts,
    getAccountById,
    updateAccountSnapshot,
    replaceArenaTop20Entries,
    upsertAppSetting,
    getAppSettingsByPrefix,
    getFragmentCatalogMap,
    getHuntTargets,
    getDefaultFragments,
    updateTargetQty,
    updateUpgradeHeroQueue,
    insertRunLog
};
