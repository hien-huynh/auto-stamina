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

async function getActiveAccounts() {
    const rows = await sbRequest("game_accounts?is_active=eq.true&select=*&order=created_at.asc");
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
    try {
        await sbRequest(`game_accounts?id=eq.${encodeURIComponent(accountId)}`, {
            method: "PATCH",
            body
        });
    } catch (err) {
        if (body.last_arena_stats !== undefined && String(err.message || "").includes("last_arena_stats")) {
            const fallbackBody = { ...body };
            delete fallbackBody.last_arena_stats;
            try {
                await sbRequest(`game_accounts?id=eq.${encodeURIComponent(accountId)}`, {
                    method: "PATCH",
                    body: fallbackBody
                });
                console.log(`[SB-WARN] Cột last_arena_stats chưa được tạo trên Supabase (đã lưu SP/KC thành công). Hãy chạy SQL ALTER TABLE để bật đếm Đấu Trường.`);
                return;
            } catch (_e2) {}
        }
        console.log(`[SB-WARN] Không thể cập nhật snapshot SP cho account ${accountId}: ${err.message}`);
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

async function insertRunLog(payload) {
    if (!hasConfig()) return;
    try {
        await sbRequest("run_logs", { method: "POST", body: payload });
    } catch (err) {
        console.log(`[SB-WARN] Không thể ghi run_logs: ${err.message}`);
    }
}

module.exports = {
    hasConfig,
    getActiveAccounts,
    getAccountById,
    updateAccountSnapshot,
    getFragmentCatalogMap,
    getHuntTargets,
    getDefaultFragments,
    updateTargetQty,
    insertRunLog
};
