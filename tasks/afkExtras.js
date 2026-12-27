const { sleep } = require("../core/gameClient");

const SMALL_BONE_ITEM_ID = 60010; // Xương Thú Nhỏ (~10.000 Vàng/miếng)
const BRONZE_BOX_TAG = 1;
const BRONZE_FREE_CD_SEC = 600;   // 10 phút giữa 2 lần mở Rương Đồng miễn phí
const BRONZE_FREE_MAX = 5;        // Tối đa 5 lần miễn phí/ngày (0 Vàng)
const HIRE_MIN_HOLD_SEC = 1800;   // 30 phút tối thiểu ở trại lính đánh thuê trước khi RemoveHire
const WAR_STATUS_FIGHT = 4;       // WarConst.GROUP_FIGHT_STATUS_FIGHT
const CROSS_BOSS_DAILY_MAX = 5;

async function getServerTimeSec(client) {
    const tRes = await client.postRpc("Time", []);
    if (tRes.ok && tRes.data) {
        const s = Number(tRes.data.time || tRes.data.server_time || 0);
        if (s > 0) return s;
    }
    return Math.floor(Date.now() / 1000);
}

async function getDailyCountObj(client) {
    const res = await client.postRpc("DailyInfo", []);
    return (res.ok && res.data && res.data.dailyCount && typeof res.data.dailyCount === "object")
        ? res.data.dailyCount
        : {};
}

// 1. Điểm danh hàng ngày (SignInInfo -> SignIn)
async function runDailySignIn(client) {
    const infoRes = await client.postRpc("SignInInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[SIGN-IN] Lỗi SignInInfo: ${infoRes.error || "lỗi"}`);
        return { signed: false, skipped: true, note: "" };
    }
    const nowSec = await getServerTimeSec(client);
    const vnDay = new Date((nowSec + 7 * 3600) * 1000).getUTCDate();
    const days = Array.isArray(infoRes.data.days) ? infoRes.data.days : Object.values(infoRes.data.days || {});
    const alreadySigned = days.some((d) => d && Number(d.day) === vnDay);
    if (alreadySigned) {
        console.log(`[SIGN-IN] Hôm nay (ngày ${vnDay}) đã điểm danh rồi -> Bỏ qua.`);
        return { signed: false, skipped: true, note: "" };
    }
    const sRes = await client.postRpc("SignIn", []);
    if (!sRes.ok) {
        console.log(`[SIGN-IN] Lỗi SignIn: ${sRes.error || "lỗi"}`);
        return { signed: false, skipped: false, note: "" };
    }
    console.log(`[SIGN-IN] Điểm danh hàng ngày (ngày ${vnDay}) thành công!`);
    return { signed: true, skipped: false, note: "Điểm danh OK" };
}

// 2. Mở 1 lần Rương Đồng MIỄN PHÍ (0 Vàng, tối đa 5 lần/ngày, CD 10 phút) -> hoàn thành NV #2 qua 5 phiên
async function tryOpenOneFreeBronzeBox(client, configs) {
    const gv = (configs && configs.globalVarMap) || {};
    const freeCd = Number(gv.BRONE_FREE_TIME) || BRONZE_FREE_CD_SEC;
    const maxFree = Number(gv.BRONZE_FREE_COUNT) || BRONZE_FREE_MAX;

    const [dc, nowSec] = await Promise.all([
        getDailyCountObj(client),
        getServerTimeSec(client)
    ]);

    const usedToday = Number(dc.BRONZE_BOX_TODAY_BUT_COUNT) || 0;
    const lastBuySec = Number(dc.BRONZE_BOX_LAST_BUT_TIME) || 0;
    if (usedToday >= maxFree) {
        console.log(`[BRONZE-BOX] Đã mở đủ ${usedToday}/${maxFree} Rương Đồng miễn phí hôm nay -> Bỏ qua (0 Vàng).`);
        return { opened: false, usedToday, maxFree, note: "" };
    }

    const elapsed = lastBuySec > 0 ? (nowSec - lastBuySec) : freeCd;
    if (lastBuySec > 0 && elapsed < freeCd) {
        const remain = Math.ceil(freeCd - elapsed);
        console.log(`[BRONZE-BOX] Đang hồi chiêu Rương Đồng miễn phí (còn ${remain}s) -> Bỏ qua để tuyệt đối không tốn Vàng.`);
        return { opened: false, usedToday, maxFree, note: "" };
    }

    const bRes = await client.postRpc("BuyBox", [BRONZE_BOX_TAG, 1]);
    if (!bRes.ok) {
        console.log(`[BRONZE-BOX] Lỗi mở Rương Đồng miễn phí: ${bRes.error || "lỗi"}`);
        return { opened: false, usedToday, maxFree, note: "" };
    }

    const nextCount = usedToday + 1;
    console.log(`[BRONZE-BOX] Mở Rương Đồng miễn phí thành công (${nextCount}/${maxFree}, 0 Vàng)!`);
    return { opened: true, usedToday: nextCount, maxFree, note: `Rương đồng free (${nextCount}/${maxFree})` };
}

// 3. Cử lính đánh thuê bang hội (NV #15) — CHẠY SAU KHI CHIẾM CỨ ĐIỂM XONG!
// Nếu còn slot trống -> SetHire; nếu đủ slot & tướng ở trại > 30 phút -> RemoveHire rồi SetHire lại CHÍNH XÁC tướng đó.
async function runMercenaryHireDaily(client, heros = [], playerState = {}) {
    const dc = await getDailyCountObj(client);
    if (Number(dc.PLAYER_COMPLETE_DAILT_TASK_15) > 0 || Number(dc.PLAYER_DIALY_TASK_15) >= 1) {
        console.log("[THUE-LINH] Nhiệm vụ #15 (Cử lính đánh thuê) đã hoàn thành hôm nay -> Bỏ qua.");
        return { done: false, skipped: true, note: "" };
    }

    const [hireRes, nowSec] = await Promise.all([
        client.postRpc("GetPlayerHires", []),
        getServerTimeSec(client)
    ]);
    if (!hireRes.ok || !hireRes.data) {
        console.log(`[THUE-LINH] Không lấy được danh sách trại lính (có thể chưa vào bang hội): ${hireRes.error || "lỗi"}`);
        return { done: false, skipped: true, note: "" };
    }

    const hires = Array.isArray(hireRes.data.hires) ? hireRes.data.hires.filter(Boolean) : [];
    const vipLv = Math.min(15, Number(playerState && playerState.vipLv) || 0);
    const hireLimit = 2 + Math.floor(vipLv / 5);

    // Trường hợp 1: Còn slot trống -> chọn ninja mạnh nhất chưa cho thuê để SetHire
    if (hires.length < hireLimit) {
        const hiredSet = new Set(hires.map((h) => Number(h.hero_id) || 0));
        const candidate = (Array.isArray(heros) ? heros : []).find((h) => {
            const hid = Number(h && (h.hero_id || h.id)) || 0;
            return hid > 0 && !hiredSet.has(hid);
        });
        if (!candidate) {
            console.log("[THUE-LINH] Không có ninja trống để cử đi.");
            return { done: false, skipped: true, note: "" };
        }
        const heroId = Number(candidate.hero_id || candidate.id);
        const sRes = await client.postRpc("SetHire", [heroId]);
        if (!sRes.ok) {
            console.log(`[THUE-LINH] Lỗi SetHire(${heroId}): ${sRes.error || "lỗi"}`);
            return { done: false, skipped: false, note: "" };
        }
        console.log(`[THUE-LINH] Đã cử Ninja ID=${heroId} vào trại lính đánh thuê (slot trống)!`);
        return { done: true, skipped: false, heroId, note: `Thuê lính #${heroId}` };
    }

    // Trường hợp 2: Đủ slot -> tìm tướng đã ở trại > 30 phút (1800s) -> RemoveHire rồi SetHire lại CHÍNH XÁC tướng đó
    const eligible = hires
        .map((h) => ({
            heroId: Number(h.hero_id) || 0,
            elapsedSec: nowSec - (Number(h.hire_time) || 0)
        }))
        .filter((x) => x.heroId > 0 && x.elapsedSec >= HIRE_MIN_HOLD_SEC)
        .sort((a, b) => b.elapsedSec - a.elapsedSec);

    if (eligible.length === 0) {
        console.log("[THUE-LINH] Các tướng trong trại đều chưa đủ 30 phút để thu hồi -> Bỏ qua.");
        return { done: false, skipped: true, note: "" };
    }

    const picked = eligible[0];
    console.log(`[THUE-LINH] Đã đủ ${hires.length}/${hireLimit} slot -> RemoveHire Ninja ID=${picked.heroId} (đã ở trại ${Math.floor(picked.elapsedSec / 60)}p) rồi SetHire lại đúng tướng đó...`);
    const rmRes = await client.postRpc("RemoveHire", [picked.heroId]);
    if (!rmRes.ok) {
        console.log(`[THUE-LINH] Lỗi RemoveHire(${picked.heroId}): ${rmRes.error || "lỗi"}`);
        return { done: false, skipped: false, note: "" };
    }
    await sleep(400);

    const setRes = await client.postRpc("SetHire", [picked.heroId]);
    if (!setRes.ok) {
        console.log(`[THUE-LINH] Đã RemoveHire(${picked.heroId}) nhưng lỗi SetHire lại: ${setRes.error || "lỗi"}`);
        return { done: false, skipped: false, note: "" };
    }
    console.log(`[THUE-LINH] Đã RemoveHire & SetHire lại chính xác Ninja ID=${picked.heroId} thành công!`);
    return { done: true, skipped: false, heroId: picked.heroId, note: `Thuê lại lính #${picked.heroId}` };
}

// 4. Nâng kỹ năng 3 lần bằng Vàng (NV #7) — chọn bất kỳ ninja nào có kỹ năng chưa max
async function runUpgradeSkill3Times(client, configs, heros = [], playerState = {}) {
    const dc = await getDailyCountObj(client);
    const doneCount = Number(dc.PLAYER_DIALY_TASK_7) || 0;
    if (Number(dc.PLAYER_COMPLETE_DAILT_TASK_7) > 0 || doneCount >= 3) {
        console.log(`[NANG-SKILL] Nhiệm vụ #7 (Nâng kỹ năng) đã xong (${doneCount}/3) -> Bỏ qua.`);
        return { upgraded: 0, skipped: true, note: "" };
    }

    const needTimes = Math.max(0, 3 - doneCount);
    const infoRes = await client.postRpc("SkillUpgradeInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[NANG-SKILL] Lỗi SkillUpgradeInfo: ${infoRes.error || "lỗi"}`);
        return { upgraded: 0, skipped: true, note: "" };
    }

    // Tạo danh sách các kỹ năng chưa max (ưu tiên skill cấp thấp nhất để tốn ít Vàng nhất)
    const heroMap = (configs && configs.heroMap) || {};
    const candidates = [];
    for (const h of (Array.isArray(heros) ? heros : [])) {
        if (!h) continue;
        const heroId = Number(h.hero_id || h.id) || 0;
        const heroLv = Number(h.lv || h.level) || 1;
        const quality = Number(h.quality) || 1;
        const cfg = heroMap[heroId];
        if (!heroId || !cfg || heroLv < 2) continue;

        const slots = [
            { slot: 1, minQ: 1, maxLv: heroLv },
            { slot: 2, minQ: 2, maxLv: heroLv },
            { slot: 3, minQ: 4, maxLv: Math.max(1, heroLv - 20) },
            { slot: 4, minQ: 7, maxLv: Math.max(1, heroLv - 40) }
        ];
        for (const s of slots) {
            if (quality < s.minQ) continue;
            const skillId = Number(cfg[`skill_id_${s.slot}`]) || 0;
            if (!skillId) continue;
            const curLv = Number(h[`skill_${s.slot}_lv`]) || 1;
            if (curLv < s.maxLv) {
                candidates.push({
                    heroId,
                    heroName: cfg.name || `Hero_${heroId}`,
                    skillId,
                    curLv,
                    maxLv: s.maxLv
                });
            }
        }
    }

    if (candidates.length === 0) {
        console.log("[NANG-SKILL] Tất cả kỹ năng của các ninja đều đã max cấp -> Bỏ qua.");
        return { upgraded: 0, skipped: true, note: "" };
    }

    candidates.sort((a, b) => a.curLv - b.curLv);

    let upgraded = 0;
    let idx = 0;
    while (upgraded < needTimes && idx < candidates.length) {
        const cand = candidates[idx];
        if (cand.curLv >= cand.maxLv) {
            idx++;
            continue;
        }
        const uRes = await client.postRpc("UpgradeSkill", [cand.heroId, cand.skillId]);
        if (!uRes.ok) {
            const errStr = String(uRes.error || "");
            console.log(`[NANG-SKILL] Lỗi UpgradeSkill(${cand.heroName}, skill=${cand.skillId}): ${errStr}`);
            if (/điểm|point|vàng|gold/i.test(errStr)) break;
            idx++;
            continue;
        }
        upgraded++;
        cand.curLv++;
        console.log(`[NANG-SKILL] Đã nâng kỹ năng (${upgraded}/${needTimes}) cho [${cand.heroName}] skill=${cand.skillId} -> Lv.${cand.curLv}`);
        await sleep(300);
    }

    return {
        upgraded,
        skipped: false,
        note: upgraded > 0 ? `Nâng skill +${upgraded}` : ""
    };
}

// 5. Sức mạnh Vĩ thú (NV #10) — cho ăn ĐÚNG 1 miếng Xương Thú Nhỏ (ID=60010, ~10.000 Vàng) đúng 1 lần duy nhất
async function runFeedBeastOneSmallBone(client, configs, heros = [], ownedItems = {}, playerState = {}) {
    const dc = await getDailyCountObj(client);
    if (Number(dc.PLAYER_COMPLETE_DAILT_TASK_10) > 0 || Number(dc.PLAYER_DIALY_TASK_10) >= 1) {
        console.log("[VI-THU] Nhiệm vụ #10 (Sức mạnh Vĩ thú) đã hoàn thành hôm nay -> Bỏ qua.");
        return { fed: false, skipped: true, note: "" };
    }

    const smallBoneCount = Number(ownedItems[SMALL_BONE_ITEM_ID]) || 0;
    if (smallBoneCount < 1) {
        console.log(`[VI-THU] Không có Xương Thú Nhỏ (ID=${SMALL_BONE_ITEM_ID}) trong túi -> Bỏ qua để an toàn.`);
        return { fed: false, skipped: true, note: "" };
    }
    if ((Number(playerState && playerState.gold) || 0) < 10000) {
        console.log("[VI-THU] Không đủ 10.000 Vàng để cho Vĩ thú ăn -> Bỏ qua.");
        return { fed: false, skipped: true, note: "" };
    }

    const bRes = await client.postRpc("BeastInfo", [1]);
    if (!bRes.ok || !bRes.data || !bRes.data.Beasts) {
        console.log(`[VI-THU] Lỗi BeastInfo: ${bRes.error || "không có dữ liệu"}`);
        return { fed: false, skipped: true, note: "" };
    }

    const beastsByHero = bRes.data.Beasts;
    let targetHeroId = 0;
    let targetBeastId = 0;

    for (const heroIdKey of Object.keys(beastsByHero)) {
        const list = beastsByHero[heroIdKey];
        const arr = Array.isArray(list) ? list : Object.values(list || {});
        for (const b of arr) {
            if (!b) continue;
            const bid = Number(b.beast_id || b.id) || 0;
            const lv = Number(b.lv || b.level) || 0;
            if (bid > 0 && lv < 10) {
                targetHeroId = Number(heroIdKey);
                targetBeastId = bid;
                break;
            }
        }
        if (targetHeroId > 0) break;
    }

    if (!targetHeroId || !targetBeastId) {
        console.log("[VI-THU] Không tìm thấy ninja nào có Vĩ thú chưa max cấp (< 10) để cho ăn -> Bỏ qua.");
        return { fed: false, skipped: true, note: "" };
    }

    const useItems = { [String(SMALL_BONE_ITEM_ID)]: 1 };
    const uRes = await client.postRpc("UpgradeBeastByEquip", [targetHeroId, targetBeastId, {}, useItems]);
    if (!uRes.ok) {
        console.log(`[VI-THU] Lỗi UpgradeBeastByEquip(hero=${targetHeroId}, beast=${targetBeastId}): ${uRes.error || "lỗi"}`);
        return { fed: false, skipped: false, note: "" };
    }

    ownedItems[SMALL_BONE_ITEM_ID] = Math.max(0, smallBoneCount - 1);
    const heroName = (configs && configs.heroMap && configs.heroMap[targetHeroId] && configs.heroMap[targetHeroId].name) || `Hero_${targetHeroId}`;
    console.log(`[VI-THU] Đã cho Vĩ thú #${targetBeastId} của [${heroName}] ăn 1 Xương Thú Nhỏ (ID=${SMALL_BONE_ITEM_ID}) -> Xong NV #10!`);
    return { fed: true, skipped: false, note: `Vĩ thú +1 xương nhỏ (${heroName})` };
}

// 6. Chiến Bang Hội (19:00 mỗi tối) — đánh đủ 4 lượt, ưu tiên 4 thành viên yếu nhất ở cuối cùng bang địch (mỗi trận 1 người khác nhau)
async function runGuildWar4Fights(client, configs, heros = []) {
    console.log("\n[CHIEN-BANG] Đang kiểm tra trạng thái Chiến Bang Hội...");
    await client.postRpc("GroupStatus", []);
    const stRes = await client.postRpc("GroupFightStatus", []);
    if (!stRes.ok || !stRes.data) {
        console.log(`[CHIEN-BANG] Lỗi GroupFightStatus: ${stRes.error || "lỗi"}`);
        return { fought: 0, skipped: true, note: "" };
    }

    const warStatus = Number(stRes.data.status) || 0;
    if (warStatus !== WAR_STATUS_FIGHT) {
        console.log(`[CHIEN-BANG] Hiện chưa trong giờ Chiến Bang (status=${warStatus}, cần ${WAR_STATUS_FIGHT}) -> Bỏ qua.`);
        return { fought: 0, skipped: true, note: "" };
    }

    const [infoRes, oppRes, battleRes, fighterRes] = await Promise.all([
        client.postRpc("GroupFightInfo", []),
        client.postRpc("OpponentInfo", []),
        client.postRpc("BattleInfo", []),
        client.postRpc("GetGroupFighter", [])
    ]);

    if (!oppRes.ok || !oppRes.data || !Array.isArray(oppRes.data.opponent)) {
        console.log(`[CHIEN-BANG] Không có dữ liệu bang đối thủ: ${oppRes.error || "chưa ghép cặp"}`);
        return { fought: 0, skipped: true, note: "" };
    }
    if (!battleRes.ok || !battleRes.data || !fighterRes.ok || !fighterRes.data || !fighterRes.data.fighter) {
        console.log("[CHIEN-BANG] Không lấy được BattleInfo/GetGroupFighter -> Bỏ qua.");
        return { fought: 0, skipped: true, note: "" };
    }

    const person = fighterRes.data.fighter;
    const role = Number(person.role) || 4;
    const gv = (configs && configs.globalVarMap) || {};
    const atkLimits = String(gv.GROUP_FIGHT_ATK_COUNT || "4,4,4,4").split(",").map((x) => parseInt(x.trim(), 10) || 4);
    const maxAtk = atkLimits[role - 1] || 4;
    const usedAtk = Number(person.atk_count) || 0;
    const targetFights = Math.min(4, Math.max(0, maxAtk - usedAtk));

    if (targetFights <= 0) {
        console.log(`[CHIEN-BANG] Đã đánh đủ lượt Chiến Bang (${usedAtk}/${maxAtk}) -> Bỏ qua.`);
        return { fought: 0, skipped: true, note: "" };
    }

    const lineupStatus = Array.isArray(battleRes.data.targetLineupStatus)
        ? battleRes.data.targetLineupStatus
        : Object.values(battleRes.data.targetLineupStatus || {});
    const statusById = Object.create(null);
    for (const s of lineupStatus) {
        if (s && s.player_id) statusById[Number(s.player_id)] = s;
    }

    // Khớp thứ tự init_oppositeScroll trong game.js rồi đảo ngược từ CUỐI LÊN ĐẦU (thành viên thường cấp thấp nhất trước)
    const leaders = [];
    const normals = [];
    for (const opp of oppRes.data.opponent) {
        if (!opp || !opp.player_id) continue;
        const st = statusById[Number(opp.player_id)];
        if (!st) continue; // Không xếp đội hình thủ
        const r = Number(opp.role) || 4;
        if (r === 1 || r === 2) leaders.push({ ...opp, _st: st });
        else normals.push({ ...opp, _st: st });
    }

    leaders.sort((a, b) => (Number(a.role) - Number(b.role)) || (Number(b.lv) - Number(a.lv)) || (Number(a.player_id) - Number(b.player_id)));
    normals.sort((a, b) => (Number(b.lv) - Number(a.lv)) || (Number(a.player_id) - Number(b.player_id)));

    // Đảo ngược: người yếu nhất nằm ở cuối cùng bang địch lên đầu danh sách đánh!
    const weakestFirst = [].concat(normals.slice().reverse(), leaders.slice().reverse());
    const top5Csv = (Array.isArray(heros) ? heros : [])
        .map((h) => Number(h && (h.hero_id || h.id)) || 0)
        .filter(Boolean)
        .slice(0, 5)
        .join(",");

    if (!top5Csv) {
        console.log("[CHIEN-BANG] Không có đội hình ninja để đánh Chiến Bang.");
        return { fought: 0, skipped: true, note: "" };
    }

    let fought = 0;
    const attackedIds = new Set();
    const foughtNames = [];

    for (const opp of weakestFirst) {
        if (fought >= targetFights) break;
        const pid = Number(opp.player_id);
        if (!pid || attackedIds.has(pid)) continue;
        if (Number(opp._st && opp._st.status) === 1) continue; // Đang bị người khác đánh

        console.log(`[CHIEN-BANG] Lượt #${fought + 1}/${targetFights}: Khiêu chiến [${opp.name || pid}] (Lv.${opp.lv || "?"}, role=${opp.role})...`);
        const fRes = await client.postRpc("AfterGroupFight", [top5Csv, "", pid]);
        if (!fRes.ok) {
            const errStr = String(fRes.error || "lỗi");
            console.log(`[CHIEN-BANG] Bỏ qua [${opp.name || pid}]: ${errStr}`);
            if (/hết lượt|công kích|đã kết thúc|số lần/i.test(errStr)) break;
            await sleep(500);
            continue;
        }

        attackedIds.add(pid);
        fought++;
        foughtNames.push(opp.name || `#${pid}`);
        console.log(`[CHIEN-BANG] Hoàn tất trận #${fought}/${targetFights} vs [${opp.name || pid}]!`);
        if (fought < targetFights) await sleep(1200);
    }

    return {
        fought,
        skipped: false,
        note: fought > 0 ? `Chiến Bang ${fought}/${targetFights} (${foughtNames.join(", ")})` : ""
    };
}

// 7. Boss Thế Giới Liên Server (CrossBoss — đủ 5/5 lượt/ngày, Boss Thường type=0 miễn phí 0 KC, top 5 tướng mạnh nhất)
async function runCrossWorldBoss5Fights(client, heros = []) {
    console.log("\n[BOSS-TG] Đang kiểm tra Boss Thế Giới Liên Server (mục tiêu 5/5 lượt)...");
    const infoRes = await client.postRpc("CrossBossInfo", []);
    if (!infoRes.ok || !infoRes.data) {
        console.log(`[BOSS-TG] Không lấy được CrossBossInfo (có thể chưa mở): ${infoRes.error || "lỗi"}`);
        return { fought: 0, totalDone: 0, skipped: true, note: "" };
    }

    let fightCount = Number(infoRes.data.fightCount) || 0;
    const remain = Math.max(0, CROSS_BOSS_DAILY_MAX - fightCount);
    if (remain <= 0) {
        console.log(`[BOSS-TG] Đã đánh đủ ${fightCount}/${CROSS_BOSS_DAILY_MAX} lượt Boss Thế Giới hôm nay -> Bỏ qua.`);
        return { fought: 0, totalDone: fightCount, skipped: true, note: "" };
    }

    const sortedHeroIds = (Array.isArray(heros) ? heros : [])
        .map((h) => Number(h && (h.hero_id || h.id)) || 0)
        .filter(Boolean);

    if (sortedHeroIds.length === 0) {
        console.log("[BOSS-TG] Không có ninja để đánh Boss Thế Giới.");
        return { fought: 0, totalDone: fightCount, skipped: true, note: "" };
    }

    const rawJoinIds = infoRes.data.join_hero_ids;
    const parsedJoinIds = Array.isArray(rawJoinIds)
        ? rawJoinIds
        : (typeof rawJoinIds === "string" && rawJoinIds.trim() ? rawJoinIds.split(",") : []);
    const usedHeroSet = new Set(
        parsedJoinIds
            .map((x) => Number(String(x).trim()))
            .filter(Boolean)
    );

    let fought = 0;
    for (let i = 1; i <= remain; i++) {
        // Ưu tiên 5 tướng mạnh nhất đầu tiên (chưa bị khóa trong join_hero_ids; nếu không khóa thì dùng lại top 5)
        let squad = sortedHeroIds.filter((id) => !usedHeroSet.has(id)).slice(0, 5);
        if (squad.length === 0) {
            squad = sortedHeroIds.slice(0, 5);
        }
        const lineupCsv = squad.join(",");

        // type = 0 (MAPCONST.TAB_COMMON = Boss Thường, 0 KC; tuyệt đối không dùng type = 1 tốn KC)
        const fRes = await client.postRpc("CrossBossFight", [lineupCsv, 0]);
        if (!fRes.ok) {
            const errStr = String(fRes.error || "lỗi");
            console.log(`[BOSS-TG] Dừng tại lượt #${i}/${remain}: ${errStr}`);
            break;
        }

        fought++;
        fightCount++;
        for (const id of squad) usedHeroSet.add(id);
        console.log(`[BOSS-TG] Đánh Boss Thế Giới thành công lượt #${fightCount}/${CROSS_BOSS_DAILY_MAX} (Đội: ${lineupCsv})`);
        if (i < remain) await sleep(1200);
    }

    return {
        fought,
        totalDone: fightCount,
        skipped: false,
        note: fought > 0 ? `Boss TG ${fightCount}/${CROSS_BOSS_DAILY_MAX}` : ""
    };
}

module.exports = {
    SMALL_BONE_ITEM_ID,
    runDailySignIn,
    tryOpenOneFreeBronzeBox,
    runMercenaryHireDaily,
    runUpgradeSkill3Times,
    runFeedBeastOneSmallBone,
    runGuildWar4Fights,
    runCrossWorldBoss5Fights
};
