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

async function getServerSec(client) {
    const tRes = await client.postRpc("Time", []);
    if (tRes.ok && tRes.data) {
        const s = Number(tRes.data.time || tRes.data.server_time || 0);
        if (s > 0) return s;
    }
    return Math.floor(Date.now() / 1000);
}

async function runNormalArenaOnce(client, heros, serverSec) {
    const infoRes = await client.postRpc("ArenaInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[ARENA-THUONG] Lỗi ArenaInfo: ${infoRes.error || "lỗi"}`);
        return { mode: "normal", ok: false, reason: "INFO_ERR" };
    }

    const fightCount = Number(infoRes.data.fightCount) || 0;
    const lastFightTime = Number(infoRes.data.lastFightTime) || 0;
    const dailyLimit = 5;
    const cdLimit = 300;

    if (fightCount >= dailyLimit) {
        console.log(`[ARENA-THUONG] Hết lượt (${fightCount}/${dailyLimit}) -> Mua thêm +1 lượt...`);
        const buyRes = await client.postRpc("BuyGoods2", [3001]);
        if (!buyRes.ok) {
            console.log(`[ARENA-THUONG] Không mua được lượt: ${buyRes.error || "lỗi"}`);
            return { mode: "normal", ok: false, reason: "BUY_TURN_FAILED" };
        }
        await sleep(300);
    }

    const elapsed = serverSec - lastFightTime;
    if (lastFightTime > 0 && elapsed < cdLimit) {
        const remain = cdLimit - elapsed;
        console.log(`[ARENA-THUONG] Đang hồi chiêu (còn ${remain}s) -> Bỏ qua.`);
        return { mode: "normal", ok: false, reason: "IN_COOLDOWN", remainCd: remain };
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
        return { mode: "normal", ok: false, reason: "NO_TARGET" };
    }

    const lineupCsv = heros.slice(0, 5).map(getHeroId).filter(Boolean).join(",");
    if (!lineupCsv) {
        console.log("[ARENA-THUONG] Không có tướng xuất chiến.");
        return { mode: "normal", ok: false, reason: "NO_HERO" };
    }

    await client.postRpc("SetArenaLineup", [1, lineupCsv]);
    await sleep(randomDelayMs(400, 800));
    const reqId = `${Date.now()}_${Math.random()}`;
    const fightRes = await client.postRpc("ArenaFight", [target.fighter_id, "FIGHT_SCENE", lineupCsv, 2, reqId]);
    if (!fightRes.ok || !fightRes.data) {
        console.log(`[ARENA-THUONG] Lỗi ArenaFight: ${fightRes.error || "lỗi"}`);
        return { mode: "normal", ok: false, reason: "FIGHT_ERR" };
    }

    const isWin = Number(fightRes.data.isWin) === 1 || (fightRes.data.fight_data && String(fightRes.data.fight_data).includes('"result":true'));
    console.log(`[ARENA-THUONG] Đấu Top ${target.rank} [${target.player_name}] (LC=${target.fight_value || "?"}) -> ${isWin ? "THẮNG" : "THUA"}`);
    return { mode: "normal", ok: true, win: isWin };
}

async function runLimitedArenaOnce(client, heros, serverSec) {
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
    const allowedHeros = heros.filter((h) => {
        const cid = getHeroId(h);
        if (!cid) return false;
        if (bannedIds.includes(cid)) return false;
        if (allowedIds && allowedIds.length > 0) return allowedIds.includes(cid);
        return true;
    });

    const lineupCsv = allowedHeros.slice(0, 5).map(getHeroId).join(",");
    if (!lineupCsv) {
        console.log("[ARENA-GIOIHAN] Không có tướng hợp lệ hôm nay.");
        return { mode: "limited", ok: false, reason: "NO_ALLOWED_HERO" };
    }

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

async function runKageArenaOnce(client, heros, serverSec) {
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

    const top15 = heros.slice(0, 15);
    const pack = [[], [], []];
    for (let i = 0; i < top15.length; i++) pack[Math.floor(i / 5)].push(top15[i]);
    if (pack[1].length === 0 || pack[2].length === 0) {
        pack[0] = []; pack[1] = []; pack[2] = [];
        for (let i = 0; i < top15.length; i++) pack[i % 3].push(top15[i]);
    }
    const t1 = pack[0].map(getHeroId).filter(Boolean).join(",");
    const t2 = pack[1].map(getHeroId).filter(Boolean).join(",");
    const t3 = pack[2].map(getHeroId).filter(Boolean).join(",");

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

async function runAutoArenaAll3(client, heros) {
    console.log("\n[ARENA] Bắt đầu đánh 1 lượt cả 3 đấu trường (Thường / Giới Hạn / Lôi Đài Kage)...");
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
    results.push(await runSafe("ARENA-THUONG", () => runNormalArenaOnce(client, heros, serverSec)));
    await sleep(randomDelayMs(600, 1200));

    results.push(await runSafe("ARENA-GIOIHAN", () => runLimitedArenaOnce(client, heros, serverSec)));
    await sleep(randomDelayMs(600, 1200));

    results.push(await runSafe("ARENA-KAGE", () => runKageArenaOnce(client, heros, serverSec)));

    const fought = results.filter((r) => r && r.ok).length;
    const wins = results.filter((r) => r && r.ok && r.win).length;
    console.log(`[ARENA] Hoàn tất 3 đấu trường: Đã đánh ${fought}/3 | Thắng ${wins}/${fought}.`);
    return { fought, wins, results };
}

module.exports = {
    runAutoArenaAll3
};
