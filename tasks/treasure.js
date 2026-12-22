const { sleep, randomDelayMs, getVietnamTimeInfo } = require("../core/gameClient");
const engine = require("../core/headlessBattleEngine");

const TREASURE_TYPE_BONE = 3; // MineralData.HOLD_LIN = 3 (Khai thác xương)
const TREASURE_MAX_SLOTS = 3;

function isOutOfPlunderTurnsMsg(msg) {
    const lower = String(msg || "").toLowerCase();
    return lower.includes("hết lượt") || lower.includes("hết số lần") || lower.includes("cướp đoạt") || lower.includes("lượt cướp") || lower.includes("lượt đoạt");
}

const PLUNDER_CFG = {
    targetDiamonds: 20,
    preCheckEnabled: true,
    preCheckTrials: 6,
    minPreCheckWins: 1,
    preCheckEarlyPassWins: 2,
    maxScenarioCount: 30,
    enableAutoSkill: true,
    autoBuyPlunderTimes: true,
    maxBuyCount: 5,
    maxBuyPrice: 100,
    searchMinDelayMs: 3000,
    searchMaxDelayMs: 3500,
    emptyRetryDelayMs: 3200,
    maxSearchPerTurn: 120,
    maxConsecutiveEmpty: 10,
    maxErrorsPerSession: 8
};

async function runAutoOccupyBoneTreasureIf1AM(client, sortedHeros, heroMap) {
    const vnTime = getVietnamTimeInfo();
    const forceRun = process.env.FORCE_TREASURE === "1";
    const is1AmWindow = vnTime.hour === 1;
    const is5AmWindow = vnTime.hour === 5 && vnTime.minute <= 30;

    if (!is1AmWindow && !is5AmWindow && !forceRun) {
        console.log(`[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted} (không phải khung 01:00-01:59 hoặc 05:00-05:30) -> Bỏ qua kiểm tra chiếm cứ điểm.`);
        return;
    }

    console.log(`\n[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted}${forceRun ? " (FORCE_TREASURE=1)" : ""} -> Đang kiểm tra cứ điểm...`);
    let tRes = await client.postRpc("PlayerTreasure", []);
    if (!tRes.ok || !tRes.data) {
        console.log(`[CU-DIEM] Lỗi PlayerTreasure: ${tRes.error || "không có dữ liệu"}`);
        return;
    }

    let treasures = Array.isArray(tRes.data.treasures) ? tRes.data.treasures : [];

    // Kiểm tra & nhận thưởng các cứ điểm đã hoàn thành (can_pick === 1) trước khi chiếm mới
    const claimable = treasures.filter((tr) => tr && Number(tr.can_pick) === 1 && tr.id);
    if (claimable.length > 0) {
        console.log(`[CU-DIEM] Phát hiện ${claimable.length} cứ điểm đã xong chờ nhận thưởng -> Tiến hành nhận thưởng...`);
        let claimedAny = false;
        for (const tr of claimable) {
            const revRes = await client.postRpc("ReviceTreasure", [tr.id]);
            if (revRes.ok) {
                claimedAny = true;
                console.log(`[CU-DIEM] Đã nhận thưởng cứ điểm ID=${tr.id}!`);
            } else {
                console.log(`[CU-DIEM] Lỗi nhận thưởng cứ điểm ID=${tr.id}: ${revRes.error || "lỗi"}`);
            }
            await sleep(350);
        }
        if (claimedAny) {
            tRes = await client.postRpc("PlayerTreasure", []);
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
        const dugRes = await client.postRpc("DugTreasure", [TREASURE_TYPE_BONE, lineupCsv]);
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

async function runAutoPlunderTreasureAt9AM(client, configs, { playerAttr, herosObj, bagData }) {
    const vnTime = getVietnamTimeInfo();
    const forceRun = process.env.FORCE_PLUNDER === "1";

    if (vnTime.hour !== 9 && !forceRun) {
        console.log(`[CUOP-CD] Giờ VN hiện tại: ${vnTime.formatted} (không phải khung 09:00-09:59) -> Bỏ qua cướp cứ điểm.`);
        return { skipped: true, wins: 0, totalKC: 0, totalGold: 0 };
    }

    console.log(`\n[CUOP-CD] Giờ VN hiện tại: ${vnTime.formatted}${forceRun ? " (FORCE_PLUNDER=1)" : ""} -> Bắt đầu Cướp cứ điểm (>= ${PLUNDER_CFG.targetDiamonds} KC)...`);

    const sb = await engine.getHeadlessEngine(configs.rawText, {
        gameBundleUrl: configs.gameBundleUrl,
        nrpatchBundleUrl: configs.nrpatchBundleUrl,
        nrpatchText: configs.nrpatchText
    });
    const [timeRes, dailyRes, multiRes, secretsRes, lineupRes] = await Promise.all([
        client.postRpc("Time", []),
        client.postRpc("DailyInfo", []),
        client.postRpc("GetTreasureDropMulti", []),
        client.postRpc("GetSecrets", []),
        client.postRpc("GetHeroLineup", [])
    ]);

    let serverTimeOffsetMs = 0;
    if (timeRes.ok && timeRes.data) {
        const srvSec = Number(timeRes.data.time || timeRes.data.server_time || 0);
        if (srvSec > 0) serverTimeOffsetMs = srvSec * 1000 - Date.now();
    }
    sb.Cache.getServerTime = () => Date.now() + serverTimeOffsetMs;

    if (multiRes.ok && multiRes.data) {
        sb.MineralData.stoneRate = multiRes.data.stone_rate != null ? Number(multiRes.data.stone_rate) : null;
        sb.MineralData.candyFull = multiRes.data.candy_full != null ? Number(multiRes.data.candy_full) : null;
        sb.MineralData.raidLossPct = Number(multiRes.data.raid_loss_pct) || 0;
        sb.MineralData.raidCandyLoss = Number(multiRes.data.raid_candy_loss) || 0;
        sb.MineralData.mulit = multiRes.data.mulit ? (Number(multiRes.data.mulit) + 1) : 1;
    }

    const lineupData = (lineupRes.ok && lineupRes.data) ? lineupRes.data : {};
    engine.syncAccountToEngine(sb, {
        playerAttr,
        herosObj,
        secretsArr: (secretsRes.ok && secretsRes.data && Array.isArray(secretsRes.data.secrets)) ? secretsRes.data.secrets : [],
        bagData,
        mineralStr: lineupData.mineral_str || "",
        commonStr: lineupData.common_str || ""
    });

    const dc = (dailyRes.ok && dailyRes.data && dailyRes.data.dailyCount) ? dailyRes.data.dailyCount : {};
    const vipLv = Number(playerAttr && playerAttr.vip_lv) || 0;
    const plunderMax = 2 + vipLv;
    let plunderUsed = Number(dc.PLUNDER_COUNT) || 0;
    let plunderRemain = Math.max(0, plunderMax - plunderUsed);

    const armyArr = engine.buildMineralAttackLineup(sb);
    if (armyArr.length === 0) {
        console.log("[CUOP-CD] Không có đội hình ninja để đi cướp.");
        return { skipped: false, wins: 0, totalKC: 0, totalGold: 0 };
    }

    const findCost = Number(sb.MineralData.FIND_GOLD) || 200;
    let curGold = Number(playerAttr && playerAttr.gold) || 0;
    let curStone = Number(playerAttr && playerAttr.stone) || 0;
    const skippedHardIds = Object.create(null);

    async function tryBuyPlunderTurns(buysInSession) {
        if (!PLUNDER_CFG.autoBuyPlunderTimes) {
            return { bought: false, reason: "Đã tắt autoBuyPlunderTimes" };
        }
        if (PLUNDER_CFG.maxBuyCount !== null && buysInSession >= Number(PLUNDER_CFG.maxBuyCount)) {
            return { bought: false, reason: `Đạt giới hạn mua phiên (${buysInSession}/${PLUNDER_CFG.maxBuyCount})` };
        }

        const goodsId = (sb.ConfigGoods2 && sb.ConfigGoods2.ID_PLUNDER_BUY) ? sb.ConfigGoods2.ID_PLUNDER_BUY : 10001;
        const cRes = await client.postRpc("DailyGet", ["PLAYER_GOODS2_COUNT_ID_10001"]);
        if (!cRes.ok || !cRes.data) {
            return { bought: false, reason: `Lỗi đọc lượt mua (${cRes.error || "lỗi"})` };
        }

        const boughtToday = Number(cRes.data.value) || 0;
        const maxBuyToday = vipLv + 1;
        if (boughtToday >= maxBuyToday) {
            return { bought: false, reason: `Hết lượt mua VIP trong ngày (${boughtToday}/${maxBuyToday})` };
        }

        const good = (sb.Config && sb.Config.goods2 && sb.Config.goods2[goodsId]) ? sb.Config.goods2[goodsId][boughtToday + 1] : null;
        if (!good) {
            return { bought: false, reason: `Không còn gói mua kế tiếp (${boughtToday}/${maxBuyToday})` };
        }

        const price = Number(good.price) || 0;
        const addTurns = Number(good.value) || 1;
        if (PLUNDER_CFG.maxBuyPrice !== null && price > Number(PLUNDER_CFG.maxBuyPrice)) {
            return { bought: false, reason: `Giá mua (${price} KC) vượt maxBuyPrice (${PLUNDER_CFG.maxBuyPrice})` };
        }

        const pInfoRes = await client.postRpc("PlayerInfo", []);
        if (pInfoRes.ok && pInfoRes.data && pInfoRes.data.player_attr) {
            const a = pInfoRes.data.player_attr;
            if (a.stone !== undefined) curStone = Number(a.stone);
            if (a.gold !== undefined) curGold = Number(a.gold);
        }
        if (curStone < price) {
            return { bought: false, reason: `Không đủ Kim Cương (Có ${curStone}, cần ${price})` };
        }

        console.log(`[CUOP-CD] Hết lượt -> Mua thêm +${addTurns} lượt (lần ${boughtToday + 1}/${maxBuyToday}, giá ${price} KC)...`);
        const bRes = await client.postRpc("BuyGoods2", [goodsId]);
        if (!bRes.ok) {
            return { bought: false, reason: `Server từ chối mua: ${bRes.error || "lỗi"}` };
        }

        curStone = Math.max(0, curStone - price);
        const pcRes = await client.postRpc("DailyGet", ["PLUNDER_COUNT"]);
        if (pcRes.ok && pcRes.data) {
            plunderUsed = Number(pcRes.data.value) || 0;
            plunderRemain = Math.max(0, plunderMax - plunderUsed);
        } else {
            plunderRemain += addTurns;
        }
        console.log(`[CUOP-CD] Mua thành công +${addTurns} lượt (-${price} KC) | Lượt còn: ${plunderRemain} | Đã mua: ${boughtToday + 1}/${maxBuyToday}`);
        return { bought: true, price, addTurns };
    }

    let wins = 0;
    let totalKC = 0;
    let totalGold = 0;
    let buysInSession = 0;
    let foughtCount = 0;
    let errCount = 0;

    while (true) {
        if (plunderRemain <= 0) {
            const buyRes = await tryBuyPlunderTurns(buysInSession);
            if (!buyRes.bought) {
                console.log(`[CUOP-CD] Dừng: ${buyRes.reason}.`);
                break;
            }
            buysInSession++;
            await sleep(400);
            continue;
        }

        console.log(`\n[CUOP-CD] --- Trận #${foughtCount + 1} | Lượt còn: ${plunderRemain} | Vàng: ${curGold.toLocaleString()} ---`);
        let matched = null;
        let searchesTurn = 0;
        let emptySeq = 0;
        let fatal = false;

        while (true) {
            if (searchesTurn >= PLUNDER_CFG.maxSearchPerTurn) {
                console.log(`[CUOP-CD] Đạt giới hạn ${PLUNDER_CFG.maxSearchPerTurn} lần tìm/lượt -> Dừng.`);
                fatal = true;
                break;
            }
            if (curGold < findCost) {
                console.log(`[CUOP-CD] Không đủ vàng tìm kiếm (${curGold} < ${findCost}) -> Dừng.`);
                fatal = true;
                break;
            }

            searchesTurn++;
            const sRes = await client.postRpc("SearchTreasure", []);
            curGold = Math.max(0, curGold - findCost);

            if (!sRes.ok) {
                console.log(`[CUOP-CD] SearchTreasure lỗi: ${sRes.error || "lỗi"}`);
                if (isOutOfPlunderTurnsMsg(sRes.error)) {
                    plunderRemain = 0;
                    break;
                }
                errCount++;
                if (errCount >= PLUNDER_CFG.maxErrorsPerSession) {
                    fatal = true;
                    break;
                }
                await sleep(PLUNDER_CFG.emptyRetryDelayMs);
                continue;
            }

            const raw = sRes.data ? sRes.data.treasure : null;
            if (!raw || Number(raw.id || 0) === 0) {
                emptySeq++;
                if (emptySeq >= PLUNDER_CFG.maxConsecutiveEmpty) {
                    console.log(`[CUOP-CD] Tìm ${emptySeq} lần liên tiếp trống -> Dừng.`);
                    fatal = true;
                    break;
                }
                await sleep(PLUNDER_CFG.emptyRetryDelayMs);
                continue;
            }
            emptySeq = 0;

            const kc = engine.calcLootableDiamonds(sb, raw);
            if (skippedHardIds[String(raw.id)]) {
                console.log(`[CUOP-CD] #${searchesTurn} Bỏ qua [${raw.player_name}] (quá mạnh trước đó)`);
                await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
                continue;
            }

            if (kc < PLUNDER_CFG.targetDiamonds) {
                console.log(`[CUOP-CD] #${searchesTurn} [${raw.player_name}]: ${kc} KC (< ${PLUNDER_CFG.targetDiamonds}) -> Tìm tiếp...`);
                await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
                continue;
            }

            console.log(`[CUOP-CD] #${searchesTurn} Tìm thấy [${raw.player_name}] (Lv.${raw.player_lv}, LC=${raw.fight_value}) -> ${kc} KC!`);
            matched = raw;
            break;
        }

        if (fatal) break;
        if (!matched) continue;

        // Soi nhà địch trước khi đánh (giống thao tác tay)
        await sleep(randomDelayMs(800, 1400));
        const infoRes = await client.postRpc("TreasureInfo", [matched.player_id, matched.id]);
        if (!infoRes.ok || !infoRes.data || !infoRes.data.treasure) {
            await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
            continue;
        }

        const targetVo = new sb.PlunderVo(infoRes.data.treasure);
        const confKC = engine.calcLootableDiamonds(sb, targetVo);
        if (!targetVo.heros || targetVo.heros.length === 0 || confKC < PLUNDER_CFG.targetDiamonds) {
            await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
            continue;
        }

        // Chấm nháp 0 tốn lượt trước khi gọi BeforePlunderTreasure
        if (PLUNDER_CFG.preCheckEnabled) {
            const pre = engine.evaluatePreBattleWinChance(sb, infoRes.data.treasure, armyArr, PLUNDER_CFG);
            if (!pre.pass) {
                skippedHardIds[String(targetVo.id)] = true;
                console.log(`[CUOP-CD] Chấm nháp [${targetVo.player_name}]: Thắng ${pre.wins}/${pre.runs} -> Né địch mạnh (0 tốn lượt)!`);
                await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
                continue;
            }
            console.log(`[CUOP-CD] Chấm nháp [${targetVo.player_name}]: Đạt (${pre.wins}/${pre.runs} thắng, ${pre.elapsedMs}ms) -> Vào trận thật!`);
        }

        await sleep(randomDelayMs(1000, 2000));
        const initPack = engine.createFreshPlunderBattleModel(sb, infoRes.data.treasure, armyArr);
        const beforeRes = await client.postRpc("BeforePlunderTreasure", [
            targetVo.player_id,
            targetVo.id,
            initPack.heroCfgIds.join(","),
            initPack.hireStr
        ]);

        if (!beforeRes.ok || !beforeRes.data || !beforeRes.data.sign) {
            const bErr = String(beforeRes.error || "lỗi");
            console.log(`[CUOP-CD] BeforePlunderTreasure lỗi: ${bErr}`);
            if (isOutOfPlunderTurnsMsg(bErr)) {
                plunderRemain = 0;
                continue;
            }
            errCount++;
            if (errCount >= PLUNDER_CFG.maxErrorsPerSession) break;
            await sleep(PLUNDER_CFG.emptyRetryDelayMs);
            continue;
        }

        const signCode = beforeRes.data.sign;
        const seed = beforeRes.data.seed;
        let winningSim = null;
        let attemptsTried = 0;

        for (let attempt = 1; attempt <= PLUNDER_CFG.maxScenarioCount; attempt++) {
            attemptsTried = attempt;
            const simBm = (attempt === 1) ? initPack.bm : engine.createFreshPlunderBattleModel(sb, infoRes.data.treasure, armyArr).bm;
            simBm.signCode = signCode;
            const sim = engine.simulatePlunderInstant(sb, simBm, seed, PLUNDER_CFG.enableAutoSkill, attempt);
            if (sim.ok && sim.win) {
                winningSim = sim;
                break;
            }
        }

        if (!winningSim) {
            console.log(`[CUOP-CD] Dò đủ ${attemptsTried} kịch bản vẫn thua [${targetVo.player_name}] -> Bỏ qua không gửi kết quả!`);
            await sleep(randomDelayMs(PLUNDER_CFG.searchMinDelayMs, PLUNDER_CFG.searchMaxDelayMs));
            continue;
        }

        // Chờ đúng thời gian trận đấu tốc độ x2 + jitter tự nhiên trước khi gửi AfterPlunderTreasure
        const battleWaitMs = Math.max(5000, winningSim.battleMsX2) + randomDelayMs(1000, 2000);
        console.log(`[CUOP-CD] Kịch bản #${attemptsTried} THẮNG [${winningSim.scenarioLabel}] -> Đợi ${(battleWaitMs / 1000).toFixed(1)}s (tốc độ x2) rồi gửi kết quả...`);
        await sleep(battleWaitMs);

        const fightData = JSON.stringify({
            skillCastList: winningSim.skillCastList,
            WINSIZE: sb.WINSIZE || { width: 1136, height: 640 },
            BATTLE_POSITION: sb.BATTLE_POSITION || { x: -390.5, y: 250 }
        });

        const afterRes = await client.postRpc("AfterPlunderTreasure", [signCode, 1, fightData]);
        if (!afterRes.ok) {
            console.log(`[CUOP-CD] AfterPlunderTreasure lỗi: ${afterRes.error || "lỗi"}`);
            errCount++;
            if (errCount >= PLUNDER_CFG.maxErrorsPerSession) break;
            continue;
        }

        errCount = 0;
        foughtCount++;
        const d = afterRes.data || {};
        const isWin = d.server_result !== 0;
        const lootGold = Number(d.gold) || 0;
        const lootKC = Number(d.tg_num) || 0;
        if (isWin) {
            wins++;
            totalGold += lootGold;
            totalKC += lootKC;
        }
        plunderRemain = Math.max(0, plunderRemain - 1);
        console.log(`[CUOP-CD] Kết quả: ${isWin ? "THẮNG" : "THUA"} | +${lootKC} KC, +${lootGold.toLocaleString()} Vàng | Lượt còn lại: ${plunderRemain}`);
        await sleep(randomDelayMs(1500, 2500));
    }

    console.log(`[CUOP-CD] Tổng kết: Thắng ${wins} trận | +${totalKC} KC | +${totalGold.toLocaleString()} Vàng.`);
    return { skipped: false, wins, totalKC, totalGold };
}

module.exports = {
    runAutoOccupyBoneTreasureIf1AM,
    runAutoPlunderTreasureAt9AM
};
