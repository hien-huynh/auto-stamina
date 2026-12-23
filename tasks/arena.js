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
    if (res.reason === "IN_COOLDOWN") return `${label}: CD ${res.remainCd || "?"}s`;
    if (res.reason === "BUY_TURN_FAILED") return `${label}: hết lượt`;
    return `${label}: bỏ qua (${res.reason || "lỗi"})`;
}

async function runAutoArenaAll3(client, heros, heroMap = null) {
    console.log("\n[ARENA] Bắt đầu đánh 1 lượt cả 3 đấu trường (Thường / Giới Hạn / Lôi Đài Kage) - Ưu tiên đội hình Thủ...");
    let serverSec = Math.floor(Date.now() / 1000);
    try {
        serverSec = await getServerSec(client);
    } catch (_e) {}

    const runSafe = async (label, fn) => {
        try {
            return await fn();
        } catch (err) {
            console.log(`[${label}] Lỗi ngoại lệ (${err && err.message ? err.message : err}) -> Bỏ qua.`);
            return { ok: false, reason: "EXCEPTION" };
        }
    };

    const results = [];
    const rNormal = await runSafe("ARENA-THUONG", () => runNormalArenaOnce(client, heros, serverSec, heroMap));
    results.push(rNormal);
    const normalDefIds = (rNormal && Array.isArray(rNormal.normalDefIds)) ? rNormal.normalDefIds : [];
    await sleep(randomDelayMs(600, 1200));

    const rLimited = await runSafe("ARENA-GIOIHAN", () => runLimitedArenaOnce(client, heros, serverSec, normalDefIds, heroMap));
    results.push(rLimited);
    await sleep(randomDelayMs(600, 1200));

    const rKage = await runSafe("ARENA-KAGE", () => runKageArenaOnce(client, heros, serverSec, normalDefIds, heroMap));
    results.push(rKage);

    const fought = results.filter((r) => r && r.ok).length;
    const wins = results.filter((r) => r && r.ok && r.win).length;
    const detail = [
        formatArenaItemNote("Thường", rNormal),
        formatArenaItemNote("Giới hạn", rLimited),
        formatArenaItemNote("Kage", rKage)
    ].join(" | ");
    const summary = `Đấu trường ${fought}/3 (Thắng ${wins}) — ${detail}`;
    console.log(`[ARENA] Hoàn tất 3 đấu trường: ${summary}`);
    return { fought, wins, results, summary };
}

module.exports = {
    parseHeroIdList,
    runAutoArenaAll3
};
