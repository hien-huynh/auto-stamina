const AUTH_URL = "https://nro.legalistech.xyz:8443/__api/api/gate01/auth?api=signin";
const RPC_URL = "https://nro.legalistech.xyz:8443/__api/s/2/rpc";
const USERNAME = process.env.GAME_USER;
const PASSWORD = process.env.GAME_PASS;

const CLIENT_V = "web:apk";
const CLIENT_NRB = "c65b61bf8f64";

let currentToken = null;
let ridCounter = 1;
const sessionPrefix = Date.now().toString(36);
let rateLimitHits = 0;

const CONFIG_URL = "https://nro.legalistech.xyz:8443/res_vn/ConfigData.json";
const QUALITY_MAX_QUALITY = 17;
const MIN_SP_TO_CONTINUE = 6;
const TREASURE_TYPE_BONE = 3; // MineralData.HOLD_LIN = 3 (Khai thác xương)
const TREASURE_MAX_SLOTS = 3;

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function randomDelayMs(minMs = 10000, maxMs = 12000) {
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

function isRateLimitMessage(msg) {
    const s = String(msg || "").toLowerCase();
    return s.includes("too fast") || s.includes("quá nhanh") || s.includes("rate") || s.includes("frequent") || s.includes("busy") || s.includes("thao tác");
}

function createAdaptiveDelay(initialMs = 300, minMs = 280, maxMs = 650, jitterMs = 40) {
    let curMs = initialMs;
    let lastHits = rateLimitHits;
    let cleanStreak = 0;
    return {
        async wait() {
            if (rateLimitHits > lastHits) {
                lastHits = rateLimitHits;
                cleanStreak = 0;
                curMs = Math.min(maxMs, Math.round(curMs * 1.25));
            } else {
                cleanStreak++;
                if (cleanStreak >= 12 && curMs > minMs) {
                    cleanStreak = 0;
                    curMs = Math.max(minMs, curMs - 20);
                }
            }
            const jitter = jitterMs > 0 ? Math.floor(Math.random() * jitterMs) : 0;
            await sleep(curMs + jitter);
        }
    };
}

function nextRid() {
    return `${sessionPrefix}-${ridCounter++}`;
}

// Bước 1: Xác thực tài khoản lấy [userId, sessionKey]
async function signIn() {
    const res = await fetch(AUTH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([USERNAME, PASSWORD])
    });

    if (!res.ok) {
        throw new Error(`SignIn HTTP lỗi: ${res.status}`);
    }

    const data = await res.json();
    if (!Array.isArray(data) || data.length < 2) {
        throw new Error(`SignIn thất bại: ${JSON.stringify(data)}`);
    }

    return { userId: data[0], sessionKey: data[1] };
}

// Hàm gửi RPC dùng chung (có tự động cập nhật X-Token và retry khi rate-limit / lỗi mạng)
async function postRpc(funcName, params = [], maxRetries = 3) {
    const backoffSchedule = [800, 1500, 2500, 3500];
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const headers = { "Content-Type": "application/json" };
        if (currentToken) headers["X-Token"] = currentToken;

        const body = JSON.stringify({
            func_name: funcName,
            params,
            rid: nextRid(),
            v: CLIENT_V,
            nrb: CLIENT_NRB
        });

        try {
            const res = await fetch(RPC_URL, { method: "POST", headers, body });
            const out = await res.json();

            if (out && out.token) {
                currentToken = out.token;
            }

            const packets = Array.isArray(out.packets) ? out.packets : [];
            const mainPkg = packets.find(p => (p.func_name || p.cmd) === funcName);
            const errPkg = packets.find(p => p.error || p.err);

            if (errPkg) {
                const errObj = errPkg.error || errPkg.err;
                const errMsg = (typeof errObj === "object" && errObj && errObj.msg)
                    ? String(errObj.msg)
                    : JSON.stringify(errObj);

                if (isRateLimitMessage(errMsg)) {
                    rateLimitHits++;
                    if (attempt < maxRetries) {
                        const waitMs = backoffSchedule[Math.min(attempt, backoffSchedule.length - 1)];
                        console.log(`[RATE-LIMIT] ${funcName}: ${errMsg} -> Nghỉ ${waitMs}ms...`);
                        await sleep(waitMs);
                        continue;
                    }
                }
                return { ok: false, error: errMsg, packets };
            }

            if (!res.ok || !mainPkg) {
                return { ok: false, error: `HTTP ${res.status} / thiếu packet ${funcName}`, packets };
            }

            return { ok: true, data: mainPkg.data, packets };
        } catch (err) {
            console.error(`[NET_ERR] ${funcName} lần ${attempt + 1}:`, err.message);
            if (attempt === maxRetries) return { ok: false, error: err.message, packets: [] };
            await sleep(1000);
        }
    }
}

async function loadGameConfigs() {
    const res = await fetch(CONFIG_URL);
    if (!res.ok) throw new Error(`Không tải được ConfigData.json: HTTP ${res.status}`);
    const raw = await res.json();

    const heroMap = Object.create(null);
    for (const h of (raw.hero || [])) heroMap[Number(h.id)] = h;

    const heroQualityMap = Object.create(null);
    for (const q of (raw.hero_quality || [])) {
        heroQualityMap[`${Number(q.hero_id)}_${Number(q.quality)}`] = q;
    }

    const equipMap = Object.create(null);
    for (const e of (raw.equip || [])) equipMap[Number(e.id)] = e;

    const itemMap = Object.create(null);
    for (const it of (raw.item || [])) itemMap[Number(it.id)] = it;

    const chapterMap = Object.create(null);
    for (const ch of (raw.chapter || [])) chapterMap[Number(ch.id)] = ch;

    const globalVarMap = Object.create(null);
    for (const gv of (raw.global_var || [])) {
        if (gv && gv.k) globalVarMap[String(gv.k)] = gv.v_string;
    }

    return { heroMap, heroQualityMap, equipMap, itemMap, chapterMap, globalVarMap };
}

function resolveStageDiff(stageId, chapterMap) {
    const ch = chapterMap[Number(stageId)];
    if (ch && ch.difficult) return Number(ch.difficult);
    if (stageId >= 51000 && stageId < 52000) return 2;
    if (stageId >= 52000 && stageId < 53000) return 3;
    if (stageId >= 53000 && stageId < 54000) return 16;
    return 1;
}

function getDiffOpenLevel(diff, globalVarMap) {
    if (diff === 2) return Number(globalVarMap.DIFF_2_OPEN_LV) || 5;
    if (diff === 3) return Number(globalVarMap.DIFF_3_OPEN_LV) || 10;
    return 1;
}

function getSuggestedStages(eqCfg, itemMap, chapterMap) {
    const forgeId = Number(eqCfg.forge_id) || 0;
    let rawStr = "";
    if (forgeId > 0 && itemMap[forgeId] && itemMap[forgeId].drop_chapters) {
        rawStr = String(itemMap[forgeId].drop_chapters);
    } else if (eqCfg.drop_chapters) {
        rawStr = String(eqCfg.drop_chapters);
    }
    if (!rawStr || rawStr === "0") return [];
    return rawStr
        .split("/")
        .map(s => Number(s.trim()))
        .filter(id => id > 0 && Boolean(chapterMap[id]));
}

function buildLineupCsv(sortedHeros) {
    const ids = [];
    for (const h of sortedHeros) {
        const hid = Number(h.hero_id || h.id);
        if (hid > 0) ids.push(hid);
        if (ids.length >= 5) break;
    }
    return ids.join(",");
}

async function fetchPlayerState() {
    const pRes = await postRpc("PlayerInfo", []);
    if (!pRes.ok || !pRes.data || !pRes.data.player_attr) {
        throw new Error(`Lỗi PlayerInfo: ${pRes.error || "không có dữ liệu"}`);
    }
    const attr = pRes.data.player_attr;
    return {
        sp: Number(attr.sp) || 0,
        teamLv: Number(attr.team_lv) || 0,
        gold: Number(attr.gold) || 0,
        stone: Number(attr.stone) || 0
    };
}

async function checkStaminaAndDecide(contextLabel) {
    const player = await fetchPlayerState();
    const shouldContinue = player.sp >= MIN_SP_TO_CONTINUE;
    console.log(`[CHECK-SP] (${contextLabel}) Thể lực hiện tại: ${player.sp} SP | Team Lv.${player.teamLv}`);
    if (shouldContinue) {
        console.log(`[QUYẾT ĐỊNH] Còn ${player.sp} SP (>= ${MIN_SP_TO_CONTINUE} SP) -> TIẾP TỤC quét thuật tiếp theo.`);
    } else {
        console.log(`[QUYẾT ĐỊNH] Còn ${player.sp} SP (< ${MIN_SP_TO_CONTINUE} SP) -> DỪNG và kết thúc tác vụ.`);
    }
    return { shouldContinue, player };
}

async function huntTargetAcrossStages({
    stages,
    targetItemId,
    needQty,
    playerState,
    lineupCsv,
    configs,
    ownedItems,
    ownedEquips,
    isEquipDirect
}) {
    if (!stages.length) {
        return { ok: false, reasonCode: "NO_STAGES", reason: "Không có ải gợi ý rơi đồ", gained: 0 };
    }

    const { chapterMap, globalVarMap } = configs;
    const exhausted = Object.create(null);
    let stageIdx = 0;
    let gained = 0;
    let probes = 0;
    const maxProbes = 400;
    const pacer = createAdaptiveDelay(300, 280, 650, 40);

    // Lọc trước các ải chưa đủ cấp
    for (const stId of stages) {
        const ch = chapterMap[stId];
        const diff = resolveStageDiff(stId, chapterMap);
        const reqLv = Math.max(Number(ch.lv_limit) || 1, getDiffOpenLevel(diff, globalVarMap));
        if (playerState.teamLv < reqLv) {
            exhausted[String(stId)] = true;
            console.log(`[NEXT-STAGE] Ải ${stId} (${ch.name}) yêu cầu Team Lv.${reqLv} (hiện Lv.${playerState.teamLv}) -> Chưa đủ cấp, chuyển ải khác.`);
        }
    }

    while (gained < needQty && probes < maxProbes) {
        let pickedStage = 0;
        for (let k = 0; k < stages.length; k++) {
            const idx = (stageIdx + k) % stages.length;
            if (!exhausted[String(stages[idx])]) {
                pickedStage = stages[idx];
                stageIdx = idx;
                break;
            }
        }

        if (!pickedStage) {
            return {
                ok: false,
                reasonCode: "ALL_STAGES_UNAVAILABLE",
                reason: "Tất cả ải gợi ý đều đã hết lượt hoặc chưa đủ cấp",
                gained
            };
        }

        const ch = chapterMap[pickedStage];
        const diff = resolveStageDiff(pickedStage, chapterMap);
        const spCost = Number(ch.cost_sp) || 6;

        if (playerState.sp < spCost) {
            // Thử tìm ải khác rẻ SP hơn nếu có
            let foundCheaper = false;
            for (let k = 1; k < stages.length; k++) {
                const altIdx = (stageIdx + k) % stages.length;
                const altId = stages[altIdx];
                if (!exhausted[String(altId)]) {
                    const altCost = Number(chapterMap[altId].cost_sp) || 6;
                    if (playerState.sp >= altCost) {
                        stageIdx = altIdx;
                        foundCheaper = true;
                        break;
                    }
                }
            }
            if (!foundCheaper) {
                return {
                    ok: false,
                    reasonCode: "NO_SP",
                    reason: `Hết thể lực (SP=${playerState.sp}/${spCost})`,
                    gained
                };
            }
            continue;
        }

        const isNormal = (diff === 1 || diff === 2 || diff === 3 || diff === 16);
        const beforeCmd = isNormal ? "BeforeFight" : "BeforeSpecialFight";

        probes++;
        const bRes = await postRpc(beforeCmd, [pickedStage, diff, lineupCsv, ""]);
        if (!bRes.ok || !bRes.data || !bRes.data.sign) {
            exhausted[String(pickedStage)] = true;
            console.log(`[NEXT-STAGE] Ải ${pickedStage} (${ch.name}) hết lượt/bị khóa (${bRes.error || "lỗi"}) -> Chuyển sang ải khác.`);
            stageIdx = (stageIdx + 1) % stages.length;
            await pacer.wait();
            continue;
        }

        const previewItems = Array.isArray(bRes.data.items) ? bRes.data.items : [];
        let matchedQty = 0;
        for (const it of previewItems) {
            if (it && Number(it.item_id) === Number(targetItemId)) {
                matchedQty += Number(it.amount) || 1;
            }
        }

        if (matchedQty < 1) {
            await pacer.wait();
            continue;
        }

        const fightWaitMs = randomDelayMs(7000, 10000);
        await sleep(fightWaitMs);

        const aRes = await postRpc("AfterFight", [bRes.data.sign, true, 3]);
        if (!aRes.ok) {
            return {
                ok: false,
                reasonCode: "AFTER_FIGHT_ERR",
                reason: `AfterFight lỗi tại ải ${pickedStage}: ${aRes.error}`,
                gained
            };
        }

        gained += matchedQty;
        playerState.sp = Math.max(0, playerState.sp - spCost);
        if (isEquipDirect) {
            ownedEquips[targetItemId] = (ownedEquips[targetItemId] || 0) + matchedQty;
        } else {
            ownedItems[targetItemId] = (ownedItems[targetItemId] || 0) + matchedQty;
        }

        console.log(`[DROP-OK] Ải ${pickedStage} (${ch.name}): +${matchedQty} (ID=${targetItemId}) | Tiến độ: ${gained}/${needQty} | SP còn ~${playerState.sp}`);
        if (gained < needQty) await pacer.wait();
    }

    if (gained >= needQty) {
        return { ok: true, reasonCode: "DONE", reason: "Đủ số lượng", gained };
    }
    return { ok: false, reasonCode: "MAX_PROBES", reason: `Đạt giới hạn ${maxProbes} lần dò`, gained };
}

function getVietnamTimeInfo() {
    const vnDate = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const hour = vnDate.getUTCHours();
    const minute = vnDate.getUTCMinutes();
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    return { hour, minute, formatted: `${hh}:${mm} (UTC+7)` };
}

async function fetchArenaDefenseHeroIds() {
    const aRes = await postRpc("ArenaInfo", []);
    if (!aRes.ok || !aRes.data || !aRes.data.rank) {
        console.log(`[ARENA-DEF] Không lấy được đội hình thủ Đấu Trường (${aRes.error || "chưa mở/không có dữ liệu"}) -> Dùng thứ tự level.`);
        return { defMap: Object.create(null), defOrder: [] };
    }
    const rawDef = aRes.data.rank.def_heros;
    let parsed = [];
    if (typeof rawDef === "string" && rawDef.trim()) {
        try {
            parsed = JSON.parse(rawDef);
        } catch (_e) {
            parsed = [];
        }
    } else if (Array.isArray(rawDef)) {
        parsed = rawDef;
    }

    const defMap = Object.create(null);
    const defOrder = [];
    if (Array.isArray(parsed)) {
        for (const item of parsed) {
            const hid = Number(typeof item === "object" && item ? (item.hero_id || item.id) : item);
            if (hid > 0 && !defMap[hid]) {
                defMap[hid] = true;
                defOrder.push(hid);
            }
        }
    }
    return { defMap, defOrder };
}

async function runAutoOccupyBoneTreasureIf1AM(sortedHeros, heroMap) {
    const vnTime = getVietnamTimeInfo();
    const forceRun = process.env.FORCE_TREASURE === "1";
    const is1AmWindow = vnTime.hour === 1;
    const is5AmWindow = vnTime.hour === 5 && vnTime.minute <= 30;

    if (!is1AmWindow && !is5AmWindow && !forceRun) {
        console.log(`[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted} (không phải khung 01:00-01:59 hoặc 05:00-05:30) -> Bỏ qua kiểm tra chiếm cứ điểm.`);
        return;
    }

    console.log(`\n[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted}${forceRun ? " (FORCE_TREASURE=1)" : ""} -> Đang kiểm tra cứ điểm...`);
    let tRes = await postRpc("PlayerTreasure", []);
    if (!tRes.ok || !tRes.data) {
        console.log(`[CU-DIEM] Lỗi PlayerTreasure: ${tRes.error || "không có dữ liệu"}`);
        return;
    }

    let treasures = Array.isArray(tRes.data.treasures) ? tRes.data.treasures : [];

    // Kiểm tra & nhận thưởng các cứ điểm đã hoàn thành (can_pick === 1) trước khi chiếm mới
    const claimable = treasures.filter(tr => tr && Number(tr.can_pick) === 1 && tr.id);
    if (claimable.length > 0) {
        console.log(`[CU-DIEM] Phát hiện ${claimable.length} cứ điểm đã xong chờ nhận thưởng -> Tiến hành nhận thưởng...`);
        let claimedAny = false;
        for (const tr of claimable) {
            const revRes = await postRpc("ReviceTreasure", [tr.id]);
            if (revRes.ok) {
                claimedAny = true;
                console.log(`[CU-DIEM] Đã nhận thưởng cứ điểm ID=${tr.id}!`);
            } else {
                console.log(`[CU-DIEM] Lỗi nhận thưởng cứ điểm ID=${tr.id}: ${revRes.error || "lỗi"}`);
            }
            await sleep(350);
        }
        if (claimedAny) {
            tRes = await postRpc("PlayerTreasure", []);
            if (tRes.ok && tRes.data) {
                treasures = Array.isArray(tRes.data.treasures) ? tRes.data.treasures : [];
            }
        }
    }

    const busyHeroIds = Object.create(null);
    let occupiedCount = 0;

    for (const tr of treasures) {
        if (!tr) continue;
        occupiedCount++;
        if (tr.hero_ids) {
            for (const idStr of String(tr.hero_ids).split(",")) {
                const hid = Number(idStr.trim());
                if (hid > 0) busyHeroIds[hid] = true;
            }
        }
    }

    if (occupiedCount >= TREASURE_MAX_SLOTS) {
        console.log(`[CU-DIEM] Đã chiếm đủ ${occupiedCount}/${TREASURE_MAX_SLOTS} cứ điểm -> Không cần chiếm thêm.`);
        return;
    }

    const slotsToOccupy = TREASURE_MAX_SLOTS - occupiedCount;
    console.log(`[CU-DIEM] Hiện có ${occupiedCount}/${TREASURE_MAX_SLOTS} cứ điểm -> Tiến hành chiếm ${slotsToOccupy} lượt (Khai thác xương)...`);

    for (let turn = 1; turn <= slotsToOccupy; turn++) {
        const pickedIds = [];
        const pickedNames = [];

        for (const h of sortedHeros) {
            const hid = Number(h.hero_id || h.id);
            if (hid > 0 && !busyHeroIds[hid]) {
                pickedIds.push(hid);
                const hName = (heroMap[hid] && heroMap[hid].name) || `Hero_${hid}`;
                pickedNames.push(`${hName}(Lv.${Number(h.lv) || 0})`);
                if (pickedIds.length >= 5) break;
            }
        }

        if (pickedIds.length === 0) {
            console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy}: Không còn ninja khả dụng -> Dừng chiếm cứ điểm.`);
            break;
        }

        const lineupCsv = pickedIds.join(",");
        const dugRes = await postRpc("DugTreasure", [TREASURE_TYPE_BONE, lineupCsv]);
        if (!dugRes.ok) {
            console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy} thất bại: ${dugRes.error || "lỗi"}`);
            break;
        }

        for (const hid of pickedIds) {
            busyHeroIds[hid] = true;
        }
        console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy} thành công! Mục: Khai thác xương | Đội hình (${pickedIds.length}): ${pickedNames.join(", ")}`);

        if (turn < slotsToOccupy) {
            await sleep(500);
        }
    }
}

async function main() {
    console.log("1. Đang xác thực tài khoản (signin)...");
    const { userId, sessionKey } = await signIn();
    console.log(`   -> Thành công! UserID: ${userId}`);

    console.log("2. Đang đăng nhập vào Server (Login)...");
    const loginRes = await postRpc("Login", [userId, sessionKey, 0]);
    if (!loginRes.ok || !currentToken) {
        console.error("Đăng nhập Server thất bại!", loginRes.error);
        process.exit(1);
    }
    console.log("   -> Đăng nhập thành công! Đã có X-Token.");

    // ==========================================
    // AUTO QUÉT MẢNH THUẬT THEO NINJA LEVEL CAO NHẤT
    // ==========================================
    console.log("3. Đang tải ConfigData.json và đồng bộ dữ liệu nhân vật...");
    const configs = await loadGameConfigs();
    let playerState = await fetchPlayerState();

    const [herosRes, bagRes] = await Promise.all([
        postRpc("GetHeros", []),
        postRpc("BagInfo", [])
    ]);

    if (!herosRes.ok || !herosRes.data || !herosRes.data.heros) {
        throw new Error(`Lỗi GetHeros: ${herosRes.error || "không có dữ liệu"}`);
    }
    if (!bagRes.ok || !bagRes.data) {
        throw new Error(`Lỗi BagInfo: ${bagRes.error || "không có dữ liệu"}`);
    }

    const ownedItems = Object.create(null);
    for (const key in (bagRes.data.items || {})) {
        const it = bagRes.data.items[key];
        if (it && it.item_id) ownedItems[Number(it.item_id)] = Number(it.amount) || 0;
    }

    const ownedEquips = Object.create(null);
    for (const key in (bagRes.data.equip || {})) {
        const eq = bagRes.data.equip[key];
        if (eq && eq.equip_id) ownedEquips[Number(eq.equip_id)] = Number(eq.amount) || 0;
    }

    const heros = Object.values(herosRes.data.heros)
        .filter(Boolean)
        .sort((a, b) => {
            const lvDiff = (Number(b.lv) || 0) - (Number(a.lv) || 0);
            if (lvDiff !== 0) return lvDiff;
            const qDiff = (Number(b.quality) || 0) - (Number(a.quality) || 0);
            if (qDiff !== 0) return qDiff;
            return (Number(b.exp) || 0) - (Number(a.exp) || 0);
        });

    const lineupCsv = buildLineupCsv(heros);
    console.log(`   -> Team Lv.${playerState.teamLv} | SP: ${playerState.sp} | Số Ninja: ${heros.length} | Đội hình quét: [${lineupCsv}]`);

    await runAutoOccupyBoneTreasureIf1AM(heros, configs.heroMap);

    const { defMap: arenaDefMap, defOrder: arenaDefOrder } = await fetchArenaDefenseHeroIds();
    const herosForEquip = [
        ...heros.filter(h => arenaDefMap[Number(h.hero_id)]),
        ...heros.filter(h => !arenaDefMap[Number(h.hero_id)])
    ];
    if (arenaDefOrder.length > 0) {
        const defNames = arenaDefOrder.map(id => (configs.heroMap[id] && configs.heroMap[id].name) || `Hero_${id}`);
        console.log(`[ARENA-DEF] Ưu tiên học thuật cho ${arenaDefOrder.length} ninja thủ Đấu Trường trước: [${defNames.join(", ")}], sau đó theo Lv giảm dần.`);
    }

    if (playerState.sp < MIN_SP_TO_CONTINUE) {
        console.log(`[DỪNG] Thể lực ban đầu quá thấp (${playerState.sp} < ${MIN_SP_TO_CONTINUE} SP). Kết thúc tác vụ.`);
        return;
    }

    let stopAll = false;

    for (const hero of herosForEquip) {
        if (stopAll) break;

        const heroId = Number(hero.hero_id);
        const heroLv = Number(hero.lv) || 0;
        const heroQuality = Number(hero.quality) || 1;
        const heroName = (configs.heroMap[heroId] && configs.heroMap[heroId].name) || `Hero_${heroId}`;

        if (heroQuality >= QUALITY_MAX_QUALITY) {
            console.log(`[SKIP-HERO] [${heroName}] (Lv.${heroLv}) đã đạt bậc tối đa (${heroQuality}) -> Next sang ninja khác.`);
            continue;
        }

        const qCfg = configs.heroQualityMap[`${heroId}_${heroQuality}`];
        if (!qCfg) {
            console.log(`[SKIP-HERO] Không thấy cấu hình bậc ${heroQuality} cho [${heroName}] -> Next sang ninja khác.`);
            continue;
        }

        const missingSlots = [];
        for (let slotIdx = 1; slotIdx <= 6; slotIdx++) {
            if (Number(hero[`equip_${slotIdx}`]) === 0) {
                missingSlots.push({ slotIdx, eqId: Number(qCfg[`equip_${slotIdx}`]) });
            }
        }

        if (missingSlots.length === 0) {
            console.log(`[DONE-HERO] [${heroName}] (Lv.${heroLv}, Bậc ${heroQuality}) đã đủ 6 thuật -> Next sang ninja khác.`);
            continue;
        }

        console.log(`\n>>> Đang xử lý Ninja: [${heroName}] | Lv.${heroLv} | Bậc ${heroQuality} | Thiếu ${missingSlots.length} thuật`);

        for (const { slotIdx, eqId } of missingSlots) {
            if (stopAll) break;

            const eqCfg = configs.equipMap[eqId];
            if (!eqCfg) {
                console.log(`[SKIP-THUAT] Không có cấu hình thuật ID=${eqId} -> Next sang thuật khác.`);
                continue;
            }

            const eqName = eqCfg.name || `Equip_${eqId}`;
            const reqHeroLv = Number(eqCfg.level) || 0;

            // Khi chưa đủ lv học thuật -> next sang thuật khác
            if (heroLv < reqHeroLv) {
                console.log(`[SKIP-THUAT] [${heroName}] (Lv.${heroLv}) chưa đủ Lv.${reqHeroLv} để học [${eqName}] -> Next sang thuật khác.`);
                continue;
            }

            // Nếu trong túi chưa có sẵn thuật -> ghép hoặc đi quét ải tìm mảnh
            if ((ownedEquips[eqId] || 0) <= 0) {
                const forgeId = Number(eqCfg.forge_id) || 0;
                const forgeAmt = Number(eqCfg.forge_amount) || 1;

                if (forgeId > 0) {
                    const haveFrag = ownedItems[forgeId] || 0;
                    const missingFrag = Math.max(0, forgeAmt - haveFrag);

                    if (missingFrag > 0) {
                        const stages = getSuggestedStages(eqCfg, configs.itemMap, configs.chapterMap);
                        console.log(`[HUNT-FRAG] [${heroName}] ô #${slotIdx} thiếu [${eqName}] (cần ${missingFrag} mảnh ID=${forgeId}) | Ải: [${stages.join(", ")}]`);

                        const hRes = await huntTargetAcrossStages({
                            stages,
                            targetItemId: forgeId,
                            needQty: missingFrag,
                            playerState,
                            lineupCsv,
                            configs,
                            ownedItems,
                            ownedEquips,
                            isEquipDirect: false
                        });

                        if (!hRes.ok) {
                            console.log(`[HUNT-STOP] Dừng săn mảnh [${eqName}]: ${hRes.reason}`);
                        }

                        // Sau khi quét xong hoặc bị dừng giữa chừng -> kiểm tra lại thể lực hiện tại và quyết định tiếp tục hay dừng
                        const check = await checkStaminaAndDecide(`Sau săn mảnh [${eqName}]`);
                        playerState = check.player;
                        if (!check.shouldContinue) {
                            stopAll = true;
                        }
                    }

                    if ((ownedItems[forgeId] || 0) >= forgeAmt) {
                        const compRes = await postRpc("UseItem", [forgeId, 0, 0]);
                        if (!compRes.ok) {
                            console.log(`[LỖI-GHÉP] Ghép [${eqName}] thất bại: ${compRes.error} -> Next sang thuật khác.`);
                            if (stopAll) break;
                            continue;
                        }
                        ownedItems[forgeId] -= forgeAmt;
                        ownedEquips[eqId] = (ownedEquips[eqId] || 0) + 1;
                        console.log(`[COMPOSE-OK] Đã ghép xong thuật [${eqName}]!`);
                    } else {
                        if (stopAll) break;
                        continue; // Chưa đủ mảnh -> next sang thuật khác
                    }
                } else {
                    const stages = getSuggestedStages(eqCfg, configs.itemMap, configs.chapterMap);
                    console.log(`[HUNT-EQUIP] [${heroName}] ô #${slotIdx} thiếu [${eqName}] (rơi trực tiếp) | Ải: [${stages.join(", ")}]`);

                    const hRes = await huntTargetAcrossStages({
                        stages,
                        targetItemId: eqId,
                        needQty: 1,
                        playerState,
                        lineupCsv,
                        configs,
                        ownedItems,
                        ownedEquips,
                        isEquipDirect: true
                    });

                    if (!hRes.ok) {
                        console.log(`[HUNT-STOP] Dừng săn [${eqName}]: ${hRes.reason}`);
                    }

                    // Sau khi quét xong hoặc bị dừng giữa chừng -> kiểm tra lại thể lực hiện tại và quyết định tiếp tục hay dừng
                    const check = await checkStaminaAndDecide(`Sau săn [${eqName}]`);
                    playerState = check.player;
                    if (!check.shouldContinue) {
                        stopAll = true;
                    }

                    if ((ownedEquips[eqId] || 0) <= 0) {
                        if (stopAll) break;
                        continue; // Chưa săn được -> next sang thuật khác
                    }
                }
            }

            // Học thuật vào ô slotIdx
            const learnRes = await postRpc("LearnEquip", [eqId, heroId, slotIdx]);
            if (!learnRes.ok) {
                console.log(`[LỖI-HỌC] Học [${eqName}] cho [${heroName}] thất bại: ${learnRes.error} -> Next sang thuật khác.`);
                if (stopAll) break;
                continue;
            }
            ownedEquips[eqId] = Math.max(0, (ownedEquips[eqId] || 0) - 1);
            hero[`equip_${slotIdx}`] = 1;
            console.log(`[LEARN-OK] Đã học thuật ô #${slotIdx}: [${eqName}] cho [${heroName}]!`);
            if (stopAll) break;
        }

        // Kiểm tra xem ninja hiện tại đã đủ 6 thuật chưa -> đủ rồi thì next sang ninja khác
        let allLearned = true;
        for (let slotIdx = 1; slotIdx <= 6; slotIdx++) {
            if (Number(hero[`equip_${slotIdx}`]) === 0) {
                allLearned = false;
                break;
            }
        }
        if (allLearned) {
            console.log(`[DONE-HERO] [${heroName}] đã học đủ 6/6 thuật -> Next sang ninja khác!`);
        }
    }

    console.log("\n=== HOÀN TẤT TÁC VỤ AUTO QUÉT MẢNH THUẬT ===");
}

main().catch(err => {
    console.error("Lỗi nghiêm trọng:", err);
    process.exit(1);
});
