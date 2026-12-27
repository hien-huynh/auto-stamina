const { sleep, randomDelayMs } = require("../core/gameClient");

function pickWeakestOpponent(list) {
    const valid = (Array.isArray(list) ? list : []).filter((x) => x && (x.fighter_id || x.player_id));
    if (valid.length === 0) return null;
    valid.sort((a, b) => {
        const fa = Number(a.fight_value) || 0;
        const fb = Number(b.fight_value) || 0;
        if (fa > 0 && fb > 0 && fa !== fb) return fa - fb;
        return (Number(b.rank) || 0) - (Number(a.rank) || 0);
    });
    return valid[0];
}

function getHeroId(h) {
    return Number((h && (h.hero_id || h.id)) || 0);
}

// Đọc danh sách hero_id từ chuỗi JSON (rank.def_heros / def_heros_1..3), mảng object (info.defense), hoặc chuỗi CSV
function parseHeroIdList(raw) {
    if (!raw) return [];
    let arr = [];
    if (Array.isArray(raw)) {
        arr = raw;
    } else if (typeof raw === "string") {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith("[")) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) arr = parsed;
            } catch (_e) {
                arr = [];
            }
        } else {
            arr = trimmed.split(",");
        }
    }

    const seen = Object.create(null);
    const out = [];
    for (const item of arr) {
        const hid = Number((typeof item === "object" && item) ? (item.hero_id || item.id) : item);
        if (hid > 0 && !seen[hid]) {
            seen[hid] = true;
            out.push(hid);
        }
    }
    return out;
}

function buildOwnedHeroSet(heros) {
    const set = Object.create(null);
    for (const h of (Array.isArray(heros) ? heros : [])) {
        const hid = getHeroId(h);
        if (hid > 0) set[hid] = true;
    }
    return set;
}

function pickLineupWithPriority(maxCount, priorityLists, fallbackHeros, filterFn = null) {
    const picked = [];
    const used = Object.create(null);
    const canUse = (hid) => hid > 0 && !used[hid] && (!filterFn || filterFn(hid));

    for (const list of priorityLists) {
        for (const rawId of (Array.isArray(list) ? list : [])) {
            const hid = Number(rawId);
            if (canUse(hid)) {
                used[hid] = true;
                picked.push(hid);
                if (picked.length >= maxCount) return picked;
            }
        }
    }

    for (const h of (Array.isArray(fallbackHeros) ? fallbackHeros : [])) {
        const hid = getHeroId(h);
        if (canUse(hid)) {
            used[hid] = true;
            picked.push(hid);
            if (picked.length >= maxCount) return picked;
        }
    }

    return picked;
}

function formatHeroNames(ids, heroMap) {
    return ids.map((id) => (heroMap && heroMap[id] && heroMap[id].name) ? heroMap[id].name : String(id)).join(", ");
}

async function getServerSec(client) {
    const tRes = await client.postRpc("Time", []);
    if (tRes.ok && tRes.data) {
        const s = Number(tRes.data.time || tRes.data.server_time || 0);
        if (s > 0) return s;
    }
    return Math.floor(Date.now() / 1000);
}

async function runNormalArenaOnce(client, heros, serverSec, heroMap = null) {
    const ownedSet = buildOwnedHeroSet(heros);
    const infoRes = await client.postRpc("ArenaInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[ARENA-THUONG] Lỗi ArenaInfo: ${infoRes.error || "lỗi"}`);
        return { mode: "normal", ok: false, reason: "INFO_ERR", normalDefIds: [] };
    }

    // Lấy danh sách tướng đang xếp Thủ trong Đấu Trường Thường
    const normalDefIds = parseHeroIdList(infoRes.data.rank && infoRes.data.rank.def_heros)
        .filter((hid) => Boolean(ownedSet[hid]));

    const fightCount = Number(infoRes.data.fightCount) || 0;
    const lastFightTime = Number(infoRes.data.lastFightTime) || 0;
    const dailyLimit = 5;
    const cdLimit = 300;

    if (fightCount >= dailyLimit) {
        console.log(`[ARENA-THUONG] Hết lượt (${fightCount}/${dailyLimit}) -> Mua thêm +1 lượt...`);
        const buyRes = await client.postRpc("BuyGoods2", [3001]);
        if (!buyRes.ok) {
            console.log(`[ARENA-THUONG] Không mua được lượt: ${buyRes.error || "lỗi"}`);
            return { mode: "normal", ok: false, reason: "BUY_TURN_FAILED", normalDefIds };
        }
        await sleep(300);
    }

    const elapsed = serverSec - lastFightTime;
    if (lastFightTime > 0 && elapsed < cdLimit) {
        const remain = cdLimit - elapsed;
        console.log(`[ARENA-THUONG] Đang hồi chiêu (còn ${remain}s) -> Bỏ qua.`);
        return { mode: "normal", ok: false, reason: "IN_COOLDOWN", remainCd: remain, normalDefIds };
    }

    const matchRes = await client.postRpc("MatchFighters", []);
    const list = [];
    if (matchRes.ok && matchRes.data) {
        for (const rk in matchRes.data) {
            if (matchRes.data[rk]) list.push(Object.assign({ rank: Number(rk) }, matchRes.data[rk]));
        }
    }
    const target = pickWeakestOpponent(list);
    if (!target) {
        console.log("[ARENA-THUONG] Không tìm thấy đối thủ gợi ý.");
        return { mode: "normal", ok: false, reason: "NO_TARGET", normalDefIds };
    }

    // Ưu tiên tuyệt đối đội hình đang xếp Thủ trong Đấu Trường trước, thiếu mới bù từ tướng top
    const attackIds = pickLineupWithPriority(5, [normalDefIds], heros, (hid) => Boolean(ownedSet[hid]));
    const lineupCsv = attackIds.join(",");
    if (!lineupCsv) {
        console.log("[ARENA-THUONG] Không có tướng xuất chiến.");
        return { mode: "normal", ok: false, reason: "NO_HERO", normalDefIds };
    }

    console.log(`[ARENA-THUONG] Đội hình đánh (ưu tiên Thủ Đấu Trường: ${normalDefIds.length} tướng): [${formatHeroNames(attackIds, heroMap)}]`);

    await client.postRpc("SetArenaLineup", [1, lineupCsv]);
    await sleep(randomDelayMs(400, 800));
    const reqId = `${Date.now()}_${Math.random()}`;
    const fightRes = await client.postRpc("ArenaFight", [target.fighter_id, "FIGHT_SCENE", lineupCsv, 2, reqId]);
    if (!fightRes.ok || !fightRes.data) {
        console.log(`[ARENA-THUONG] Lỗi ArenaFight: ${fightRes.error || "lỗi"}`);
        return { mode: "normal", ok: false, reason: "FIGHT_ERR", normalDefIds };
    }

    const isWin = Number(fightRes.data.isWin) === 1 || (fightRes.data.fight_data && String(fightRes.data.fight_data).includes('"result":true'));
    console.log(`[ARENA-THUONG] Đấu Top ${target.rank} [${target.player_name}] (LC=${target.fight_value || "?"}) -> ${isWin ? "THẮNG" : "THUA"}`);
    return { mode: "normal", ok: true, win: isWin, normalDefIds };
}

async function runLimitedArenaOnce(client, heros, serverSec, normalDefIds = [], heroMap = null) {
    const ownedSet = buildOwnedHeroSet(heros);
    const infoRes = await client.postRpc("LimitedArenaInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[ARENA-GIOIHAN] Lỗi LimitedArenaInfo: ${infoRes.error || "lỗi"}`);
        return { mode: "limited", ok: false, reason: "INFO_ERR" };
    }

    const info = infoRes.data;
    const fightCount = Number(info.fightCount) || 0;
    const dailyFights = Number(info.dailyFights) || 5;
    const lastFightTime = Number(info.lastFightTime) || 0;
    const cdLimit = Number(info.cooldown) || 0;

    if (fightCount >= dailyFights) {
        console.log(`[ARENA-GIOIHAN] Hết lượt (${fightCount}/${dailyFights}) -> Mua thêm lượt...`);
        const buyRes = await client.postRpc("LimitedArenaBuyFights", [info.day, info.revision, info.buyCount || 0]);
        if (!buyRes.ok) {
            console.log(`[ARENA-GIOIHAN] Không mua được lượt: ${buyRes.error || "lỗi"}`);
            return { mode: "limited", ok: false, reason: "BUY_TURN_FAILED" };
        }
        await sleep(300);
    }

    const elapsed = serverSec - lastFightTime;
    if (lastFightTime > 0 && cdLimit > 0 && elapsed < cdLimit) {
        const remain = cdLimit - elapsed;
        console.log(`[ARENA-GIOIHAN] Đang hồi chiêu (còn ${remain}s) -> Bỏ qua.`);
        return { mode: "limited", ok: false, reason: "IN_COOLDOWN", remainCd: remain };
    }

    const oppRes = await client.postRpc("LimitedArenaOpponents", []);
    const fighters = (oppRes.ok && oppRes.data && Array.isArray(oppRes.data.fighters)) ? oppRes.data.fighters : [];
    const target = pickWeakestOpponent(fighters);
    if (!target) {
        console.log("[ARENA-GIOIHAN] Không tìm thấy đối thủ gợi ý.");
        return { mode: "limited", ok: false, reason: "NO_TARGET" };
    }

    const allowedIds = Array.isArray(info.heroIds) ? info.heroIds.map(Number) : null;
    const bannedIds = Array.isArray(info.bannedHeroes) ? info.bannedHeroes.map(Number) : [];
    const isAllowedToday = (cid) => {
        if (!cid || !ownedSet[cid]) return false;
        if (bannedIds.includes(cid)) return false;
        if (allowedIds && allowedIds.length > 0) return allowedIds.includes(cid);
        return true;
    };

    // Ưu tiên: 1. Đội hình Thủ Đấu Trường Giới Hạn -> 2. Đội hình Thủ Đấu Trường Thường -> 3. Tướng hợp lệ còn lại
    const limitedDefIds = parseHeroIdList(info.defense);
    const attackIds = pickLineupWithPriority(5, [limitedDefIds, normalDefIds], heros, isAllowedToday);
    const lineupCsv = attackIds.join(",");
    if (!lineupCsv) {
        console.log("[ARENA-GIOIHAN] Không có tướng hợp lệ hôm nay.");
        return { mode: "limited", ok: false, reason: "NO_ALLOWED_HERO" };
    }

    console.log(`[ARENA-GIOIHAN] Đội hình đánh (ưu tiên Thủ): [${formatHeroNames(attackIds, heroMap)}]`);

    const setRes = await client.postRpc("LimitedArenaLineup", ["attack", lineupCsv, info.day, info.revision]);
    if (!setRes.ok) {
        console.log(`[ARENA-GIOIHAN] Lỗi LimitedArenaLineup: ${setRes.error || "lỗi"}`);
        return { mode: "limited", ok: false, reason: "LINEUP_ERR" };
    }

    await sleep(randomDelayMs(400, 800));
    const fightRes = await client.postRpc("LimitedArenaFight", [target.fighter_id, info.day, info.revision]);
    if (!fightRes.ok || !fightRes.data) {
        console.log(`[ARENA-GIOIHAN] Lỗi LimitedArenaFight: ${fightRes.error || "lỗi"}`);
        return { mode: "limited", ok: false, reason: "FIGHT_ERR" };
    }

    const isWin = Boolean(fightRes.data.isWin);
    console.log(`[ARENA-GIOIHAN] Đấu Top ${target.rank} [${target.player_name}] (LC=${target.fight_value || "?"}) -> ${isWin ? "THẮNG" : "THUA"}`);
    return { mode: "limited", ok: true, win: isWin };
}

async function runKageArenaOnce(client, heros, serverSec, normalDefIds = [], heroMap = null) {
    const ownedSet = buildOwnedHeroSet(heros);
    const infoRes = await client.postRpc("DarkArenaInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[ARENA-KAGE] Lỗi DarkArenaInfo: ${infoRes.error || "lỗi"}`);
        return { mode: "kage", ok: false, reason: "INFO_ERR" };
    }

    const fightCount = Number(infoRes.data.fightCount) || 0;
    const lastFightTime = Number(infoRes.data.lastFightTime) || 0;
    const dailyLimit = 5;
    const cdLimit = 300;

    if (fightCount >= dailyLimit) {
        console.log(`[ARENA-KAGE] Hết lượt (${fightCount}/${dailyLimit}) -> Mua thêm +1 lượt...`);
        const buyRes = await client.postRpc("BuyGoods2", [12001]);
        if (!buyRes.ok) {
            console.log(`[ARENA-KAGE] Không mua được lượt: ${buyRes.error || "lỗi"}`);
            return { mode: "kage", ok: false, reason: "BUY_TURN_FAILED" };
        }
        await sleep(300);
    }

    const elapsed = serverSec - lastFightTime;
    if (lastFightTime > 0 && elapsed < cdLimit) {
        const remain = cdLimit - elapsed;
        console.log(`[ARENA-KAGE] Đang hồi chiêu (còn ${remain}s) -> Bỏ qua.`);
        return { mode: "kage", ok: false, reason: "IN_COOLDOWN", remainCd: remain };
    }

    const matchRes = await client.postRpc("MatcDarkhFighters", []);
    const list = (matchRes.ok && matchRes.data)
        ? (Array.isArray(matchRes.data) ? matchRes.data : Object.values(matchRes.data))
        : [];
    const target = pickWeakestOpponent(list);
    if (!target || !target.player_id) {
        console.log("[ARENA-KAGE] Không tìm thấy đối thủ gợi ý.");
        return { mode: "kage", ok: false, reason: "NO_TARGET" };
    }

    // Lấy đúng 3 đội hình đang xếp Thủ trong Lôi Đài Kage (def_heros_1, def_heros_2, def_heros_3)
    const rankObj = infoRes.data.rank || {};
    const rawDefTeams = [
        parseHeroIdList(rankObj.def_heros_1),
        parseHeroIdList(rankObj.def_heros_2),
        parseHeroIdList(rankObj.def_heros_3)
    ];

    const used = Object.create(null);
    const pack = [[], [], []];

    for (let tIdx = 0; tIdx < 3; tIdx++) {
        for (const hid of rawDefTeams[tIdx]) {
            if (hid > 0 && ownedSet[hid] && !used[hid] && pack[tIdx].length < 5) {
                used[hid] = true;
                pack[tIdx].push(hid);
            }
        }
    }

    const hadKageDef = (pack[0].length + pack[1].length + pack[2].length) > 0;

    // Bù các ô còn thiếu (< 5 tướng/đội): ưu tiên tướng Thủ Đấu Trường Thường trước, rồi tới tướng top còn lại
    const fallbackPool = [];
    for (const hid of normalDefIds) {
        if (hid > 0 && ownedSet[hid] && !used[hid]) {
            used[hid] = true;
            fallbackPool.push(hid);
        }
    }
    for (const h of heros) {
        const hid = getHeroId(h);
        if (hid > 0 && ownedSet[hid] && !used[hid]) {
            used[hid] = true;
            fallbackPool.push(hid);
        }
    }

    let poolIdx = 0;
    for (let tIdx = 0; tIdx < 3; tIdx++) {
        while (pack[tIdx].length < 5 && poolIdx < fallbackPool.length) {
            pack[tIdx].push(fallbackPool[poolIdx++]);
        }
    }

    // Trường hợp tài khoản quá ít tướng (< 6 tướng) khiến Đội 2 hoặc 3 trống -> rải đều để đủ 3 đội hợp lệ
    if (pack[1].length === 0 || pack[2].length === 0) {
        const allPicked = [].concat(pack[0], pack[1], pack[2]);
        pack[0] = []; pack[1] = []; pack[2] = [];
        for (let i = 0; i < allPicked.length; i++) pack[i % 3].push(allPicked[i]);
    }

    const t1 = pack[0].join(",");
    const t2 = pack[1].join(",");
    const t3 = pack[2].join(",");

    console.log(`[ARENA-KAGE] Đội hình 3 team (${hadKageDef ? "theo đội Thủ Kage" : "ưu tiên Thủ Đấu Trường"}): Đ1[${formatHeroNames(pack[0], heroMap)}] | Đ2[${formatHeroNames(pack[1], heroMap)}] | Đ3[${formatHeroNames(pack[2], heroMap)}]`);

    const setRes = await client.postRpc("SetDarkArenaLineup", [1, t1, t2, t3]);
    if (!setRes.ok) {
        console.log(`[ARENA-KAGE] Lỗi SetDarkArenaLineup: ${setRes.error || "lỗi"}`);
        return { mode: "kage", ok: false, reason: "LINEUP_ERR" };
    }

    await sleep(randomDelayMs(400, 800));
    const fightRes = await client.postRpc("DarkArenaFight", [target.player_id]);
    if (!fightRes.ok || !fightRes.data) {
        console.log(`[ARENA-KAGE] Lỗi DarkArenaFight: ${fightRes.error || "lỗi"}`);
        return { mode: "kage", ok: false, reason: "FIGHT_ERR" };
    }

    const isWin = Number(fightRes.data.isWin) === 1 || Boolean(fightRes.data.win);
    console.log(`[ARENA-KAGE] Đấu Top ${target.rank} [${target.player_name}] (LC=${target.fight_value || "?"}) -> ${isWin ? "THẮNG" : "THUA"}`);
    return { mode: "kage", ok: true, win: isWin };
}

function formatArenaItemNote(label, res) {
    if (!res) return `${label}: lỗi`;
    if (res.ok) return `${label}: ${res.win ? "Thắng" : "Thua"}`;
    if (res.reason === "DAILY_20_DONE") return `${label}: đủ 20/20`;
    if (res.reason === "BLACKOUT_SETTLEMENT") return `${label}: nghỉ tổng kết (20h-21h)`;
    if (res.reason === "KAGE_CLOSED_NIGHT") return `${label}: đóng cửa (0h-8h)`;
    if (res.reason === "IN_COOLDOWN") return `${label}: CD ${res.remainCd || "?"}s`;
    if (res.reason === "BUY_TURN_FAILED") return `${label}: hết lượt`;
    return `${label}: bỏ qua (${res.reason || "lỗi"})`;
}

function getVnDateKey() {
    const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const y = vn.getUTCFullYear();
    const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
    const d = String(vn.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function getVnMinutesOfDay(nowMs = Date.now()) {
    const vn = new Date(Number(nowMs) + 7 * 60 * 60 * 1000);
    return vn.getUTCHours() * 60 + vn.getUTCMinutes();
}

// Khung giờ tổng kết đấu trường (20:00-21:00 VN, chừa biên an toàn 19:55-21:05 VN): cấm đánh CẢ 3 đấu trường
function isArenaBlackoutWindow(nowMs = Date.now()) {
    const mins = getVnMinutesOfDay(nowMs);
    return mins >= (19 * 60 + 55) && mins <= (21 * 60 + 5);
}

// Khung giờ Lôi Đài Kage đóng cửa (00:00-08:00 VN, chừa biên an toàn tới 08:05 VN)
function isKageClosedWindow(nowMs = Date.now()) {
    const mins = getVnMinutesOfDay(nowMs);
    return mins < (8 * 60 + 5);
}

// Đọc chính xác số trận đã đánh & số lượt còn lại hôm nay từ server game (kể cả khi người chơi tự vào game đánh tay)
async function fetchArenaDailyStats(client) {
    const stats = {
        normal: { total: 0, cur: 0, limit: 5, bought: 0, remain: 0, ok: false },
        limited: { total: 0, cur: 0, limit: 5, bought: 0, remain: 0, ok: false },
        kage: { total: 0, cur: 0, limit: 5, bought: 0, remain: 0, ok: false },
        total_all: 0,
        date_vn: getVnDateKey(),
        updated_at: new Date().toISOString()
    };

    try {
        const [aRes, buyNormalRes] = await Promise.all([
            client.postRpc("ArenaInfo", []),
            client.postRpc("DailyGet", ["PLAYER_GOODS2_COUNT_ID_3001"])
        ]);
        if (aRes.ok && aRes.data) {
            const cur = Number(aRes.data.fightCount) || 0;
            const bought = (buyNormalRes.ok && buyNormalRes.data && buyNormalRes.data.value !== undefined)
                ? (Number(buyNormalRes.data.value) || 0)
                : 0;
            const limit = 5;
            stats.normal = {
                total: bought * 5 + cur,
                cur,
                limit,
                bought,
                remain: Math.max(0, limit - cur),
                ok: true
            };
        }
    } catch (_e) {}

    try {
        const limRes = await client.postRpc("LimitedArenaInfo", []);
        if (limRes.ok && limRes.data) {
            const cur = Number(limRes.data.fightCount) || 0;
            const limit = Number(limRes.data.dailyFights) || 5;
            const bought = Number(limRes.data.buyCount) || 0;
            stats.limited = {
                total: cur,
                cur,
                limit,
                bought,
                remain: Math.max(0, limit - cur),
                ok: true
            };
        }
    } catch (_e) {}

    try {
        const [kRes, buyKageRes] = await Promise.all([
            client.postRpc("DarkArenaInfo", []),
            client.postRpc("DailyGet", ["PLAYER_GOODS2_COUNT_ID_12001"])
        ]);
        if (kRes.ok && kRes.data) {
            const cur = Number(kRes.data.fightCount) || 0;
            const bought = (buyKageRes.ok && buyKageRes.data && buyKageRes.data.value !== undefined)
                ? (Number(buyKageRes.data.value) || 0)
                : 0;
            const limit = 5;
            stats.kage = {
                total: bought * 5 + cur,
                cur,
                limit,
                bought,
                remain: Math.max(0, limit - cur),
                ok: true
            };
        }
    } catch (_e) {}

    stats.total_all = stats.normal.total + stats.limited.total + stats.kage.total;
    return stats;
}

async function fetchNormalDefenseIdsOnly(client, heros) {
    const ownedSet = buildOwnedHeroSet(heros);
    try {
        const infoRes = await client.postRpc("ArenaInfo", []);
        if (!infoRes.ok || !infoRes.data) return [];
        return parseHeroIdList(infoRes.data.rank && infoRes.data.rank.def_heros)
            .filter((hid) => Boolean(ownedSet[hid]));
    } catch (_e) {
        return [];
    }
}

async function runAutoArena(client, heros, heroMap = null, selectedModes = ["normal", "limited", "kage"], opts = {}) {
    const modeList = Array.isArray(selectedModes) && selectedModes.length > 0
        ? selectedModes.map((m) => String(m).trim().toLowerCase())
        : ["normal", "limited", "kage"];
    const wantNormal = modeList.includes("normal");
    const wantLimited = modeList.includes("limited");
    const wantKage = modeList.includes("kage");
    const respectScheduleGuards = opts.respectScheduleGuards !== false;
    const nowMs = Number(opts.nowMs) || Date.now();

    const modeNames = [
        wantNormal ? "Thường" : null,
        wantLimited ? "Giới Hạn" : null,
        wantKage ? "Lôi Đài Kage" : null
    ].filter(Boolean);

    if (respectScheduleGuards && isArenaBlackoutWindow(nowMs)) {
        const results = [];
        const detailParts = [];
        if (wantNormal) {
            const r = { mode: "normal", ok: false, reason: "BLACKOUT_SETTLEMENT" };
            results.push(r);
            detailParts.push(formatArenaItemNote("Thường", r));
        }
        if (wantLimited) {
            const r = { mode: "limited", ok: false, reason: "BLACKOUT_SETTLEMENT" };
            results.push(r);
            detailParts.push(formatArenaItemNote("Giới hạn", r));
        }
        if (wantKage) {
            const r = { mode: "kage", ok: false, reason: "BLACKOUT_SETTLEMENT" };
            results.push(r);
            detailParts.push(formatArenaItemNote("Kage", r));
        }
        const summary = `Đấu trường 0/${results.length} (Nghỉ tổng kết 20:00-21:00 VN) — ${detailParts.join(" | ")}`;
        console.log(`\n[ARENA] ${summary}`);
        return { fought: 0, wins: 0, totalModes: results.length, results, summary };
    }

    console.log(`\n[ARENA] Bắt đầu đánh Đấu Trường (${modeNames.join(" / ")}) - Ưu tiên đội hình Thủ...`);
    let serverSec = Math.floor(nowMs / 1000);
    let dailyStats = null;
    try {
        [serverSec, dailyStats] = await Promise.all([
            getServerSec(client),
            fetchArenaDailyStats(client)
        ]);
    } catch (_e) {}

    const runSafe = async (label, fn) => {
        try {
            return await fn();
        } catch (err) {
            console.log(`[${label}] Lỗi ngoại lệ (${err && err.message ? err.message : err}) -> Bỏ qua.`);
            return { ok: false, reason: "EXCEPTION" };
        }
    };

    const isModeMaxed20 = (modeKey) => Boolean(
        dailyStats && dailyStats[modeKey] && dailyStats[modeKey].ok && Number(dailyStats[modeKey].total) >= 20
    );

    const results = [];
    const detailParts = [];
    let normalDefIds = [];
    let ranAny = false;

    if (wantNormal) {
        if (isModeMaxed20("normal")) {
            console.log("[ARENA-THUONG] Đã đạt 20/20 trận hôm nay -> Bỏ qua.");
            const rNormal = { mode: "normal", ok: false, reason: "DAILY_20_DONE" };
            results.push(rNormal);
            detailParts.push(formatArenaItemNote("Thường", rNormal));
            normalDefIds = await fetchNormalDefenseIdsOnly(client, heros);
        } else {
            const rNormal = await runSafe("ARENA-THUONG", () => runNormalArenaOnce(client, heros, serverSec, heroMap));
            results.push(rNormal);
            detailParts.push(formatArenaItemNote("Thường", rNormal));
            normalDefIds = (rNormal && Array.isArray(rNormal.normalDefIds)) ? rNormal.normalDefIds : [];
            ranAny = true;
        }
    } else if (wantLimited || wantKage) {
        // Không đánh Đấu Trường Thường nhưng vẫn đọc đội hình Thủ Thường làm dự phòng cho Giới Hạn / Kage
        normalDefIds = await fetchNormalDefenseIdsOnly(client, heros);
    }

    if (wantLimited) {
        if (isModeMaxed20("limited")) {
            console.log("[ARENA-GIOIHAN] Đã đạt 20/20 trận hôm nay -> Bỏ qua.");
            const rLimited = { mode: "limited", ok: false, reason: "DAILY_20_DONE" };
            results.push(rLimited);
            detailParts.push(formatArenaItemNote("Giới hạn", rLimited));
        } else {
            if (ranAny) await sleep(randomDelayMs(600, 1200));
            const rLimited = await runSafe("ARENA-GIOIHAN", () => runLimitedArenaOnce(client, heros, serverSec, normalDefIds, heroMap));
            results.push(rLimited);
            detailParts.push(formatArenaItemNote("Giới hạn", rLimited));
            ranAny = true;
        }
    }

    if (wantKage) {
        if (respectScheduleGuards && isKageClosedWindow(nowMs)) {
            console.log("[ARENA-KAGE] Đang trong khung 00:00–08:05 VN (Lôi Đài Kage đóng cửa) -> Bỏ qua.");
            const rKage = { mode: "kage", ok: false, reason: "KAGE_CLOSED_NIGHT" };
            results.push(rKage);
            detailParts.push(formatArenaItemNote("Kage", rKage));
        } else if (isModeMaxed20("kage")) {
            console.log("[ARENA-KAGE] Đã đạt 20/20 trận hôm nay -> Bỏ qua.");
            const rKage = { mode: "kage", ok: false, reason: "DAILY_20_DONE" };
            results.push(rKage);
            detailParts.push(formatArenaItemNote("Kage", rKage));
        } else {
            if (ranAny) await sleep(randomDelayMs(600, 1200));
            const rKage = await runSafe("ARENA-KAGE", () => runKageArenaOnce(client, heros, serverSec, normalDefIds, heroMap));
            results.push(rKage);
            detailParts.push(formatArenaItemNote("Kage", rKage));
        }
    }

    const totalModes = results.length;
    const fought = results.filter((r) => r && r.ok).length;
    const wins = results.filter((r) => r && r.ok && r.win).length;
    const summary = `Đấu trường ${fought}/${totalModes} (Thắng ${wins}) — ${detailParts.join(" | ")}`;
    console.log(`[ARENA] Hoàn tất: ${summary}`);
    return { fought, wins, totalModes, results, summary };
}

function parseCompactDefHeros(raw, ownedById = null) {
    if (!raw) return [];
    let arr = [];
    if (Array.isArray(raw)) {
        arr = raw;
    } else if (typeof raw === "string") {
        const s = raw.trim();
        if (!s) return [];
        if (s.startsWith("[")) {
            try {
                const parsed = JSON.parse(s);
                if (Array.isArray(parsed)) arr = parsed;
            } catch (_e) {
                arr = [];
            }
        } else {
            arr = s.split(",");
        }
    }

    const out = [];
    const seen = Object.create(null);
    for (const item of arr) {
        if (!item) continue;
        let hid = 0;
        let lv = 0;
        let q = 0;
        let star = 0;
        let power = 0;

        if (typeof item === "object") {
            hid = Number(item.hero_id || item.id) || 0;
            lv = Number(item.lv || item.level) || 0;
            q = Number(item.quality || item.q) || 0;
            star = Number(item.star || item.star_lv) || 0;
            power = Number(item.fight_value || item.power || item.fc) || 0;
        } else {
            hid = Number(item) || 0;
        }

        if (hid <= 0 || seen[hid]) continue;
        seen[hid] = true;

        if (ownedById && ownedById[hid]) {
            const oh = ownedById[hid];
            if (!lv) lv = Number(oh.lv || oh.level) || 1;
            if (!q) q = Number(oh.quality) || 1;
            if (!star) star = Number(oh.star || oh.star_lv) || 1;
            if (!power) power = Number(oh.fight_value || oh.power) || 0;
        }

        out.push({
            id: hid,
            lv: lv || 1,
            q: q || 1,
            star: star || 1,
            power: power || 0
        });
    }
    return out.slice(0, 5);
}

function parseRawDefHerosArray(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    if (typeof raw === "string") {
        const s = raw.trim();
        if (s.startsWith("[")) {
            try {
                const parsed = JSON.parse(s);
                if (Array.isArray(parsed)) return parsed;
            } catch (_e) {}
        }
    }
    return [];
}

// Lấy Top 20 BXH Đấu Trường Thường + Đấu Trường Giới Hạn (kèm nguyên vẹn raw_def_heros cho Battle Engine trên Web)
async function fetchArenaTop20Data(client, heros = [], playerState = null, extraState = null) {
    const ownedById = Object.create(null);
    for (const h of (Array.isArray(heros) ? heros : [])) {
        const hid = getHeroId(h);
        if (hid > 0) ownedById[hid] = h;
    }

    const nowIso = new Date().toISOString();
    const myPlayerId = Number((playerState && playerState.rawAttr && (playerState.rawAttr.player_id || playerState.rawAttr.id)) || 0);
    const out = {
        updated_at: nowIso,
        my_player_id: myPlayerId,
        normal: { my_rank: 0, my_power: 0, my_heros: [], my_def_ids: [], top20: [] },
        limited: { my_rank: 0, my_power: 0, my_heros: [], my_def_ids: [], limited_hero_ids: [], top20: [] }
    };
    const normalEntries = [];
    const limitedEntries = [];

    // Lấy thêm Bí Kíp (GetSecrets) để Battle Engine trên Web dựng 100% chỉ số thật của tài khoản
    let secretsArr = [];
    try {
        const secRes = await client.postRpc("GetSecrets", []);
        if (secRes.ok && secRes.data && Array.isArray(secRes.data.secrets)) {
            secretsArr = secRes.data.secrets;
        }
    } catch (_e) {}

    // 1. ĐẤU TRƯỜNG THƯỜNG: ArenaInfo + ArenaRank + PlayerArenaInfo (Top 20, giữ nguyên raw_def_heros)
    try {
        const [nInfoRes, nRankRes] = await Promise.all([
            client.postRpc("ArenaInfo", []),
            client.postRpc("ArenaRank", [])
        ]);

        if (nInfoRes.ok && nInfoRes.data) {
            const rObj = nInfoRes.data.rank || nInfoRes.data;
            const nFid = Number(rObj.fighter_id || nInfoRes.data.fighter_id || 0);
            if (nFid > 0 && !out.my_player_id) out.my_player_id = nFid;
            out.normal.my_rank = Number(rObj.rank || nInfoRes.data.my_rank || 0);
            out.normal.my_power = Number(rObj.fight_value || nInfoRes.data.fight_value || 0);
            out.normal.my_heros = parseCompactDefHeros(rObj.def_heros || nInfoRes.data.def_heros, ownedById);
            out.normal.my_def_ids = out.normal.my_heros.map((h) => h.id);
            if (!out.normal.my_power && out.normal.my_heros.length > 0) {
                out.normal.my_power = out.normal.my_heros.reduce((s, x) => s + (x.power || 0), 0);
            }
        }

        if (nRankRes.ok && nRankRes.data && nRankRes.data.ranks) {
            const rawRanks = nRankRes.data.ranks;
            const list = [];
            if (Array.isArray(rawRanks)) {
                for (let i = 0; i < rawRanks.length; i++) {
                    if (rawRanks[i]) list.push(Object.assign({ rank: Number(rawRanks[i].rank) || (i + 1) }, rawRanks[i]));
                }
            } else {
                for (const rk in rawRanks) {
                    if (rawRanks[rk]) list.push(Object.assign({ rank: Number(rk) || Number(rawRanks[rk].rank) || 0 }, rawRanks[rk]));
                }
            }
            list.sort((a, b) => (a.rank || 9999) - (b.rank || 9999));
            const top20Raw = list.slice(0, 20);

            for (const entry of top20Raw) {
                const fid = Number(entry.fighter_id || entry.player_id || 0);
                let rawDefArr = parseRawDefHerosArray(entry.def_heros);
                let power = Number(entry.fight_value || 0);

                // Luôn gọi PlayerArenaInfo cho Top 20 Thường để lấy full object def_heros (skills, equips, bamen, beast...)
                if (fid !== 0) {
                    const pInfo = await client.postRpc("PlayerArenaInfo", [fid]);
                    if (pInfo.ok && pInfo.data) {
                        const fullArr = parseRawDefHerosArray(pInfo.data.def_heros);
                        if (fullArr.length > 0) rawDefArr = fullArr;
                        if (Number(pInfo.data.fight_value) > 0) power = Number(pInfo.data.fight_value);
                    }
                    await sleep(140);
                }

                const defHeros = parseCompactDefHeros(rawDefArr);
                if (myPlayerId > 0 && fid === myPlayerId) {
                    if (!out.normal.my_rank) out.normal.my_rank = Number(entry.rank) || 0;
                    if (power > 0) out.normal.my_power = power;
                    if (defHeros.length > 0 && out.normal.my_heros.length === 0) {
                        out.normal.my_heros = defHeros;
                        out.normal.my_def_ids = defHeros.map((h) => h.id);
                    }
                }

                const rkNum = Number(entry.rank) || (normalEntries.length + 1);
                const pName = String(entry.player_name || entry.name || `Top #${rkNum}`);
                const pLv = Number(entry.player_lv || entry.lv || 0);

                out.normal.top20.push({
                    rank: rkNum,
                    fighter_id: fid,
                    name: pName,
                    lv: pLv,
                    power,
                    heros: defHeros
                });
                normalEntries.push({
                    mode: "normal",
                    rank: rkNum,
                    fighter_id: fid,
                    player_name: pName,
                    player_lv: pLv,
                    fight_value: power,
                    raw_def_heros: rawDefArr,
                    updated_at: nowIso
                });
            }
        }
    } catch (err) {
        console.log(`[ARENA-TOP20] Lỗi lấy BXH Đấu Trường Thường: ${err.message}`);
    }

    // 2. ĐẤU TRƯỜNG GIỚI HẠN: LimitedArenaInfo + LimitedArenaRank (Top 20, giữ nguyên raw_def_heros)
    try {
        const [lInfoRes, lRankRes] = await Promise.all([
            client.postRpc("LimitedArenaInfo", []),
            client.postRpc("LimitedArenaRank", [])
        ]);

        if (lInfoRes.ok && lInfoRes.data) {
            const info = lInfoRes.data;
            const lFid = Number(info.fighter_id || info.player_id || 0);
            if (lFid > 0 && !out.my_player_id) out.my_player_id = lFid;
            out.limited.my_rank = Number(info.rank || info.my_rank || 0);
            out.limited.my_power = Number(info.fight_value || info.power || 0);
            out.limited.my_heros = parseCompactDefHeros(info.defense || info.def_heros || info.attack, ownedById);
            out.limited.my_def_ids = out.limited.my_heros.map((h) => h.id);
            if (Array.isArray(info.heroIds)) {
                out.limited.limited_hero_ids = info.heroIds.map((x) => Number(x)).filter((x) => x > 0);
            }
            if (!out.limited.my_power && out.limited.my_heros.length > 0) {
                out.limited.my_power = out.limited.my_heros.reduce((s, x) => s + (x.power || 0), 0);
            }
        }

        if (lRankRes.ok && lRankRes.data && Array.isArray(lRankRes.data.ranks)) {
            const list = lRankRes.data.ranks.slice().sort((a, b) => (Number(a.rank) || 9999) - (Number(b.rank) || 9999));
            const top20Raw = list.slice(0, 20);
            for (const entry of top20Raw) {
                const fid = Number(entry.fighter_id || entry.player_id || 0);
                const rawDefArr = parseRawDefHerosArray(entry.def_heros);
                const defHeros = parseCompactDefHeros(rawDefArr);
                const power = Number(entry.fight_value || 0);

                if (myPlayerId > 0 && fid === myPlayerId) {
                    if (!out.limited.my_rank) out.limited.my_rank = Number(entry.rank) || 0;
                    if (power > 0) out.limited.my_power = power;
                    if (defHeros.length > 0 && out.limited.my_heros.length === 0) {
                        out.limited.my_heros = defHeros;
                        out.limited.my_def_ids = defHeros.map((h) => h.id);
                    }
                }

                const rkNum = Number(entry.rank) || (limitedEntries.length + 1);
                const pName = String(entry.player_name || entry.name || `Top #${rkNum}`);
                const pLv = Number(entry.player_lv || entry.lv || 0);

                out.limited.top20.push({
                    rank: rkNum,
                    fighter_id: fid,
                    name: pName,
                    lv: pLv,
                    power,
                    heros: defHeros
                });
                limitedEntries.push({
                    mode: "limited",
                    rank: rkNum,
                    fighter_id: fid,
                    player_name: pName,
                    player_lv: pLv,
                    fight_value: power,
                    raw_def_heros: rawDefArr,
                    updated_at: nowIso
                });
            }
        }
    } catch (err) {
        console.log(`[ARENA-TOP20] Lỗi lấy BXH Đấu Trường Giới Hạn: ${err.message}`);
    }

    const battleState = extraState ? {
        updated_at: nowIso,
        playerAttr: extraState.playerAttr || (playerState && playerState.rawAttr) || {},
        herosObj: extraState.herosObj || {},
        bagData: {
            equip: (extraState.bagData && extraState.bagData.equip) || {},
            ninja_tools: (extraState.bagData && extraState.bagData.ninja_tools) || {}
        },
        secretsArr,
        normal_def_ids: out.normal.my_def_ids,
        limited_def_ids: out.limited.my_def_ids,
        limited_hero_ids: out.limited.limited_hero_ids
    } : null;

    console.log(`[ARENA-TOP20] Đã đồng bộ BXH Top 20 (full def_heros): Thường (${normalEntries.length} người, hạng #${out.normal.my_rank || "?"}) | Giới hạn (${limitedEntries.length} người, hạng #${out.limited.my_rank || "?"})`);
    return {
        summaryTop20: out,
        normalEntries,
        limitedEntries,
        battleState
    };
}

async function runAutoArenaAll3(client, heros, heroMap = null, opts = {}) {
    return runAutoArena(client, heros, heroMap, ["normal", "limited", "kage"], opts);
}

// Chạy nhiều vòng Đấu Trường trong cùng 1 phiên AFK (tự chờ hồi chiêu ~5 phút giữa các vòng, dừng ngay khi đủ 20/20 hoặc chạm giờ tổng kết 19:55-21:05 VN)
async function runAutoArenaMultiRounds(client, heros, heroMap = null, options = {}) {
    const requestedModes = Array.isArray(options.modes) && options.modes.length > 0
        ? options.modes.map((m) => String(m).trim().toLowerCase())
        : ["normal", "limited", "kage"];
    const maxRounds = Math.max(1, Math.min(8, Number(options.maxRounds) || 3));
    const maxCdWaitSec = Math.max(10, Number(options.maxCdWaitSec) || 330);
    const cdPaddingSec = Math.max(0, Number(options.cdPaddingSec) || 6);
    const respectScheduleGuards = options.respectScheduleGuards !== false;
    const sleepFn = typeof options.sleepFn === "function" ? options.sleepFn : sleep;
    const nowFn = typeof options.nowFn === "function" ? options.nowFn : (() => Date.now());

    const TERMINAL_REASONS = new Set([
        "DAILY_20_DONE",
        "BUY_TURN_FAILED",
        "NO_HERO",
        "NO_ALLOWED_HERO",
        "BLACKOUT_SETTLEMENT",
        "KAGE_CLOSED_NIGHT"
    ]);

    let activeModes = requestedModes.slice();
    let totalFought = 0;
    let totalWins = 0;
    let roundsRun = 0;

    for (let round = 1; round <= maxRounds; round++) {
        const curMs = nowFn();
        if (respectScheduleGuards && isArenaBlackoutWindow(curMs)) {
            console.log(`[ARENA-MULTI] Vòng ${round}/${maxRounds}: Đã vào khung nghỉ tổng kết (19:55–21:05 VN) -> Dừng an toàn.`);
            break;
        }
        if (activeModes.length === 0) break;

        console.log(`\n[ARENA-MULTI] === Vòng ${round}/${maxRounds} (${activeModes.join(", ")}) ===`);
        const r = await runAutoArena(client, heros, heroMap, activeModes, {
            respectScheduleGuards,
            nowMs: curMs
        });
        roundsRun++;
        totalFought += Number(r.fought) || 0;
        totalWins += Number(r.wins) || 0;

        // Lọc các chế độ còn đánh được ở vòng tiếp theo
        const nextModes = [];
        let maxRemainCd = 0;
        let anyFought = false;
        for (const item of (r.results || [])) {
            if (!item || !item.mode) continue;
            if (item.ok) {
                anyFought = true;
                nextModes.push(item.mode);
            } else if (!TERMINAL_REASONS.has(item.reason)) {
                if (item.reason === "IN_COOLDOWN") {
                    maxRemainCd = Math.max(maxRemainCd, Number(item.remainCd) || 300);
                    nextModes.push(item.mode);
                } else if (item.reason === "INFO_ERR" || item.reason === "FIGHT_ERR") {
                    nextModes.push(item.mode);
                }
            }
        }

        // Kiểm tra nhanh nếu tất cả chế độ còn lại đã chạm 20/20 ngay sau vòng này -> dừng sớm không chờ CD thừa!
        let statsAfterRound = null;
        if (nextModes.length > 0) {
            try {
                statsAfterRound = await fetchArenaDailyStats(client);
                for (let i = nextModes.length - 1; i >= 0; i--) {
                    const mk = nextModes[i];
                    if (statsAfterRound && statsAfterRound[mk] && statsAfterRound[mk].ok && Number(statsAfterRound[mk].total) >= 20) {
                        console.log(`[ARENA-MULTI] Chế độ [${mk}] vừa đạt 20/20 -> Không cần đánh thêm.`);
                        nextModes.splice(i, 1);
                    }
                }
            } catch (_e) {}
        }

        activeModes = nextModes;
        if (activeModes.length === 0) {
            console.log("[ARENA-MULTI] Tất cả các đấu trường khả dụng đã hoàn tất (hoặc đạt 20/20) -> Kết thúc sớm.");
            break;
        }

        if (round < maxRounds) {
            const rawWaitSec = anyFought
                ? (300 + cdPaddingSec)
                : ((maxRemainCd > 0 ? maxRemainCd : 300) + cdPaddingSec);
            const waitSec = Math.min(maxCdWaitSec, Math.max(5, Math.ceil(rawWaitSec)));

            if (respectScheduleGuards && isArenaBlackoutWindow(nowFn() + waitSec * 1000)) {
                console.log(`[ARENA-MULTI] Chờ ${waitSec}s sẽ chạm khung tổng kết 19:55–21:05 VN -> Dừng sớm để an toàn.`);
                break;
            }
            console.log(`[ARENA-MULTI] Chờ hồi chiêu ${waitSec}s trước vòng ${round + 1}/${maxRounds} (còn: ${activeModes.join(", ")})...`);
            await sleepFn(waitSec * 1000);
        }
    }

    let finalStats = null;
    try {
        finalStats = await fetchArenaDailyStats(client);
    } catch (_e) {}

    const statNote = finalStats
        ? `Thường ${finalStats.normal.total}/20 | GH ${finalStats.limited.total}/20 | Kage ${finalStats.kage.total}/20`
        : "";
    const summary = `Đấu trường ${roundsRun} vòng: +${totalFought} trận (Thắng ${totalWins})${statNote ? ` [${statNote}]` : ""}`;
    console.log(`[ARENA-MULTI] Hoàn tất: ${summary}`);
    return {
        fought: totalFought,
        wins: totalWins,
        roundsRun,
        finalStats,
        summary
    };
}

module.exports = {
    parseHeroIdList,
    isArenaBlackoutWindow,
    isKageClosedWindow,
    fetchArenaDailyStats,
    fetchArenaTop20Data,
    runAutoArena,
    runAutoArenaAll3,
    runAutoArenaMultiRounds
};
