const { MIN_SP_TO_CONTINUE, sleep, randomDelayMs, buildSmartExpLineup } = require("../core/gameClient");
const { createGuildHireManager } = require("./guildHire");

const SYNC_EVERY_FRAGMENTS = 5;
const REFRESH_EXP_TEAM_EVERY_WINS = 5;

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

function getStagesForCatalogFragment(frag, configs) {
    const { chapterMap, itemMap } = configs;
    const rawList = [];
    if (frag && Array.isArray(frag.story_chapters) && frag.story_chapters.length > 0) {
        rawList.push(...frag.story_chapters);
    } else if (frag && Array.isArray(frag.drop_chapters) && frag.drop_chapters.length > 0) {
        for (const cid of frag.drop_chapters) {
            const diff = resolveStageDiff(Number(cid), chapterMap);
            if (diff === 1 || diff === 2 || diff === 3 || diff === 16) rawList.push(cid);
        }
    } else if (frag && itemMap[frag.id] && itemMap[frag.id].drop_chapters && itemMap[frag.id].drop_chapters !== "0") {
        for (const s of String(itemMap[frag.id].drop_chapters).split("/")) {
            rawList.push(Number(s.trim()));
        }
    }
    const seen = Object.create(null);
    const out = [];
    for (const id of rawList) {
        const cid = Number(id);
        if (cid > 0 && chapterMap[cid] && !seen[cid]) {
            seen[cid] = true;
            out.push(cid);
        }
    }
    return out;
}

async function huntTargetAcrossStages({
    client,
    stages,
    targetItemId,
    needQty,
    minDrop = 1,
    allowReset = true,
    hireManager = null,
    playerState,
    lineupCsv,
    getLineupCsv,
    onRefreshExpTeam,
    configs,
    ownedItems,
    ownedEquips,
    isEquipDirect,
    onProgress
}) {
    if (!stages.length) {
        return { ok: false, reasonCode: "NO_STAGES", reason: "Không có ải gợi ý rơi đồ", gained: 0, allLockedByLevel: true };
    }

    const { chapterMap, globalVarMap } = configs;
    const exhausted = Object.create(null);
    const lockedByLevel = Object.create(null);
    const resetFailed = Object.create(null);
    let stageIdx = 0;
    let gained = 0;
    let probes = 0;
    let refreshCount = 0;
    let winsSinceExpRefresh = 0;
    const maxProbes = 400;
    const pacer = {
        wait: () => sleep(randomDelayMs(1000, 3000))
    };

    // Lọc trước các ải chưa đủ cấp
    for (const stId of stages) {
        const ch = chapterMap[stId];
        const diff = resolveStageDiff(stId, chapterMap);
        const reqLv = Math.max(Number(ch.lv_limit) || 1, getDiffOpenLevel(diff, globalVarMap));
        if (playerState.teamLv < reqLv) {
            exhausted[String(stId)] = true;
            lockedByLevel[String(stId)] = true;
            console.log(`[NEXT-STAGE] Ải ${stId} (${ch.name}) yêu cầu Team Lv.${reqLv} (hiện Lv.${playerState.teamLv}) -> Chưa đủ cấp, chuyển ải khác.`);
        }
    }
    const allLockedByLevel = stages.every((stId) => Boolean(lockedByLevel[String(stId)]));

    async function tryResetExhaustedStage() {
        // Ưu tiên chọn ải Thường (diff === 1) trước vì có nhiều lượt đánh hơn, sau đó mới tới Tinh Anh (2), Anh Hùng (3)...
        const candidates = stages
            .filter((stId) => !lockedByLevel[String(stId)] && !resetFailed[String(stId)])
            .map((stId, idx) => ({ stId, diff: resolveStageDiff(stId, chapterMap), idx }))
            .sort((a, b) => {
                const pa = a.diff === 1 ? 0 : a.diff;
                const pb = b.diff === 1 ? 0 : b.diff;
                if (pa !== pb) return pa - pb;
                return a.idx - b.idx;
            });

        for (const cand of candidates) {
            const rRes = await client.postRpc("ResetChapter", [cand.stId, cand.diff]);
            if (rRes.ok) {
                refreshCount++;
                exhausted[String(cand.stId)] = false;
                const diffLabel = cand.diff === 1 ? "Thường" : cand.diff === 2 ? "Tinh Anh" : cand.diff === 3 ? "Anh Hùng" : `Diff ${cand.diff}`;
                console.log(`[AUTO-REFRESH] Đã làm mới ải ${cand.stId} (${chapterMap[cand.stId].name} - ${diffLabel}) bằng Kim Cương (lần #${refreshCount}) -> Tiếp tục quét!`);
                return cand.stId;
            }
            resetFailed[String(cand.stId)] = true;
            console.log(`[AUTO-REFRESH] Không thể làm mới ải ${cand.stId}: ${rRes.error || "lỗi"}`);
        }
        return 0;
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
            if (!allowReset) {
                return {
                    ok: false,
                    reasonCode: "ALL_FREE_STAGES_EXHAUSTED",
                    reason: allLockedByLevel
                        ? "Tất cả ải gợi ý đều chưa đủ cấp"
                        : "Đã quét hết lượt miễn phí ở các ải mở (chưa dùng Kim Cương làm mới)",
                    gained,
                    refreshCount,
                    allLockedByLevel
                };
            }
            const resetId = await tryResetExhaustedStage();
            if (resetId) {
                pickedStage = resetId;
                stageIdx = stages.indexOf(resetId);
                await sleep(300);
            } else {
                return {
                    ok: false,
                    reasonCode: "ALL_STAGES_UNAVAILABLE",
                    reason: "Tất cả ải gợi ý đều đã hết lượt / không thể làm mới thêm hoặc chưa đủ cấp",
                    gained,
                    refreshCount,
                    allLockedByLevel
                };
            }
        }

        const ch = chapterMap[pickedStage];
        const diff = resolveStageDiff(pickedStage, chapterMap);
        const spCost = Number(ch.cost_sp) || 6;

        if (playerState.sp < spCost) {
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
                    gained,
                    refreshCount,
                    allLockedByLevel
                };
            }
            continue;
        }

        const isNormal = (diff === 1 || diff === 2 || diff === 3 || diff === 16);
        const beforeCmd = isNormal ? "BeforeFight" : "BeforeSpecialFight";
        const activeLineupCsv = (typeof getLineupCsv === "function" ? getLineupCsv() : lineupCsv) || lineupCsv;

        let fightLineupCsv = activeLineupCsv;
        let hireStr = "";
        let pickedHire = null;
        if (hireManager && typeof hireManager.isEnabled === "function" && hireManager.isEnabled()) {
            const hp = await hireManager.pickForFight(activeLineupCsv, playerState);
            if (hp && hp.hireStr && hp.lineupCsv) {
                fightLineupCsv = hp.lineupCsv;
                hireStr = hp.hireStr;
                pickedHire = hp.picked || null;
            }
        }

        probes++;
        let bRes = await client.postRpc(beforeCmd, [pickedStage, diff, fightLineupCsv, hireStr]);
        if (hireStr) {
            if (bRes.ok && bRes.data && bRes.data.sign) {
                hireManager.recordBeforeFightSuccess(pickedHire, playerState);
            } else {
                // Nếu lỗi có thể do thuê lính (vượt cấp/hết vàng/lính bị thu hồi) -> thử lại 1 lần không thuê lính để tránh đánh dấu nhầm ải hết lượt
                hireManager.markHireFailed(pickedHire, bRes.error);
                bRes = await client.postRpc(beforeCmd, [pickedStage, diff, activeLineupCsv, ""]);
            }
        }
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

        const minDropNeed = Math.min(Math.max(1, Number(minDrop) || 1), Math.max(1, needQty - gained));
        if (matchedQty < minDropNeed) {
            await pacer.wait();
            continue;
        }

        const fightWaitMs = randomDelayMs(10000, 12000);
        await sleep(fightWaitMs);

        const aRes = await client.postRpc("AfterFight", [bRes.data.sign, true, 3]);
        if (!aRes.ok) {
            return {
                ok: false,
                reasonCode: "AFTER_FIGHT_ERR",
                reason: `AfterFight lỗi tại ải ${pickedStage}: ${aRes.error}`,
                gained,
                refreshCount,
                allLockedByLevel
            };
        }

        gained += matchedQty;
        winsSinceExpRefresh++;
        playerState.sp = Math.max(0, playerState.sp - spCost);
        if (isEquipDirect) {
            ownedEquips[targetItemId] = (ownedEquips[targetItemId] || 0) + matchedQty;
        } else {
            ownedItems[targetItemId] = (ownedItems[targetItemId] || 0) + matchedQty;
        }

        console.log(`[DROP-OK] Ải ${pickedStage} (${ch.name}): +${matchedQty} (ID=${targetItemId}) | Tiến độ: ${gained}/${needQty} | SP còn ~${playerState.sp}`);
        if (winsSinceExpRefresh >= REFRESH_EXP_TEAM_EVERY_WINS && typeof onRefreshExpTeam === "function") {
            winsSinceExpRefresh = 0;
            await onRefreshExpTeam();
        }
        if (typeof onProgress === "function") {
            await onProgress({
                gained,
                matchedQty,
                totalOwned: isEquipDirect ? ownedEquips[targetItemId] : ownedItems[targetItemId]
            });
        }
        if (gained < needQty) await pacer.wait();
    }

    if (gained >= needQty) {
        return { ok: true, reasonCode: "DONE", reason: "Đủ số lượng", gained, refreshCount, allLockedByLevel };
    }
    return { ok: false, reasonCode: "MAX_PROBES", reason: `Đạt giới hạn ${maxProbes} lần dò`, gained, refreshCount, allLockedByLevel };
}

async function syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState, freshPlayer = null }) {
    if (!supabase || !supabase.hasConfig() || !account || !account.id) return playerState;
    try {
        let live = freshPlayer;
        if (!live && client && typeof client.fetchPlayerState === "function") {
            live = await client.fetchPlayerState();
        }
        if (live && playerState) {
            playerState.sp = live.sp;
            playerState.gold = live.gold;
            playerState.stone = live.stone;
            playerState.teamLv = live.teamLv;
            playerState.teamExp = live.teamExp;
            playerState.vipLv = live.vipLv;
            if (live.rawAttr) playerState.rawAttr = live.rawAttr;
        }
        const cur = live || playerState;
        if (!cur) return playerState;
        const lvCfg = (configs && configs.levelMap && configs.levelMap[cur.teamLv]) || null;
        const payload = {
            last_sp: Number(cur.sp) || 0,
            last_team_lv: Number(cur.teamLv) || 0,
            last_team_exp: Number(cur.teamExp) || 0,
            last_stone: Number(cur.stone) || 0,
            last_gold: Number(cur.gold) || 0,
            last_vip_lv: Number(cur.vipLv) || 0
        };
        if (lvCfg) {
            payload.last_sp_max = lvCfg.initSp;
            payload.last_team_max_exp = lvCfg.upgExp;
        }
        if (typeof supabase.updateAccountSnapshot === "function") {
            await supabase.updateAccountSnapshot(account.id, payload);
            console.log(`[SB-SYNC] Cập nhật tài nguyên lên Website: SP=${payload.last_sp} | Vàng=${payload.last_gold.toLocaleString("vi-VN")} | KC=${payload.last_stone}`);
        }
    } catch (err) {
        console.log(`[SB-WARN] Không thể đồng bộ SP/Vàng/KC giữa phiên săn: ${err.message}`);
    }
    return playerState;
}

async function runHuntTargetsAndDefaults({
    client,
    account,
    configs,
    sbCatalogMap,
    supabase,
    playerState,
    heros = [],
    lineupCsv,
    ownedItems,
    ownedEquips,
    collectedMap
}) {
    const label = account.label || account.game_user || "Standalone";
    let stopAll = false;
    let spAfter = playerState.sp;

    const preferredExpIds = Array.isArray(account && account.exp_hero_ids)
        ? account.exp_hero_ids.map((id) => Number(id) || 0).filter(Boolean).slice(0, 5)
        : [];
    let currentHeros = Array.isArray(heros) ? heros : [];
    let activeLineupCsv = lineupCsv;
    let lastLoggedLineup = "";

    function computeActiveExpLineup(reasonLabel = "Khởi tạo") {
        if (!currentHeros.length) return activeLineupCsv;
        const res = buildSmartExpLineup(currentHeros, {
            teamLv: playerState.teamLv,
            heroLevelMap: configs.heroLevelMap,
            heroMap: configs.heroMap,
            preferredIds: preferredExpIds
        });
        if (res.lineupCsv) {
            activeLineupCsv = res.lineupCsv;
        }
        if (activeLineupCsv && activeLineupCsv !== lastLoggedLineup) {
            lastLoggedLineup = activeLineupCsv;
            const teamNames = res.picked.map((h) => {
                const hid = Number(h.hero_id || h.id) || 0;
                const nm = (configs.heroMap && configs.heroMap[hid] && configs.heroMap[hid].name) || `Hero_${hid}`;
                return `${nm}(Lv.${Number(h.lv || h.level) || 0})`;
            });
            const skipNote = res.skippedFull.length > 0 ? ` | Bỏ qua FULL EXP: ${res.skippedFull.join(", ")}` : "";
            const prefNote = preferredExpIds.length > 0 ? ` | Hàng đợi EXP: ${preferredExpIds.length} tướng` : "";
            console.log(`[EXP-TEAM] (${reasonLabel} • Team Lv.${playerState.teamLv}${prefNote}) Đội hình săn mảnh: ${teamNames.join(", ")}${skipNote}`);
        }
        return activeLineupCsv;
    }

    async function refreshHerosAndExpLineup(reasonLabel = "Cập nhật EXP") {
        try {
            const hRes = await client.postRpc("GetHeros", []);
            if (hRes.ok && hRes.data && hRes.data.heros) {
                const fresh = Object.values(hRes.data.heros).filter(Boolean);
                if (fresh.length > 0) {
                    currentHeros = fresh;
                }
            }
        } catch (_e) {}
        return computeActiveExpLineup(reasonLabel);
    }

    computeActiveExpLineup("Bắt đầu săn mảnh");
    const hireManager = await createGuildHireManager({
        client,
        account,
        configs,
        supabase,
        playerState
    });

    // 1. Săn các mục tiêu chính từ Website theo cơ chế 2 vòng thông minh:
    //    - Vòng 1 (Miễn phí - 0 KC): đi hết tất cả các ải mở của TẤT CẢ mục tiêu trước.
    //    - Vòng 2 (Làm mới KC): nếu vẫn còn SP và còn mục tiêu chưa đủ, quay lại từ mục tiêu đầu tiên để làm mới bằng Kim Cương.
    if (supabase.hasConfig() && account.id) {
        const targetList = await supabase.getHuntTargets(account.id);
        console.log(`[SB-TARGETS] Tài khoản [${label}] có ${targetList.length} mục tiêu trên Website.`);

        for (const t of targetList) {
            const realOwned = ownedItems[Number(t.fragment_id)] || 0;
            if (realOwned !== Number(t.current_qty)) {
                await supabase.updateTargetQty(t.id, realOwned);
                t.current_qty = realOwned;
            }
        }

        const pendingTargets = targetList.filter((t) => (ownedItems[Number(t.fragment_id)] || 0) < Number(t.target_qty));
        if (pendingTargets.length === 0) {
            console.log(`[SB-TARGETS] Tất cả mục tiêu tùy chỉnh đã hoàn thành (hoặc chưa đặt mục tiêu) -> Chuyển sang mảnh mặc định.`);
        } else {
            const unresettableTargetIds = Object.create(null);

            for (const allowReset of [false, true]) {
                if (stopAll || playerState.sp < MIN_SP_TO_CONTINUE) break;

                const phaseTargets = pendingTargets.filter((t) => {
                    const fragId = Number(t.fragment_id);
                    if ((ownedItems[fragId] || 0) >= Number(t.target_qty)) return false;
                    if (allowReset && unresettableTargetIds[fragId]) return false;
                    return true;
                });

                if (phaseTargets.length === 0) break;

                const phaseTag = allowReset ? "TARGET-PHASE 2/2 - LÀM MỚI KC" : "TARGET-PHASE 1/2 - MIỄN PHÍ";
                console.log(`\n[${phaseTag}] Bắt đầu quét ${phaseTargets.length} mục tiêu (SP=${playerState.sp}, ${allowReset ? "cho phép ResetChapter bằng KC" : "chỉ quét lượt miễn phí, 0 KC"})...`);

                for (const t of phaseTargets) {
                    if (stopAll || playerState.sp < MIN_SP_TO_CONTINUE) break;
                    const fragId = Number(t.fragment_id);
                    const goal = Number(t.target_qty);
                    const curOwned = ownedItems[fragId] || 0;
                    const missing = Math.max(0, goal - curOwned);
                    if (missing <= 0) continue;

                    const frag = sbCatalogMap[fragId] || configs.itemMap[fragId] || { id: fragId, name: `Mảnh_${fragId}` };
                    const fragName = frag.name || `Mảnh_${fragId}`;
                    const stages = getStagesForCatalogFragment(frag, configs);
                    const minDrop = Math.max(1, Number(t.min_drop) || 1);

                    console.log(`\n[TARGET-HUNT] [${allowReset ? "Vòng 2 • Reset KC" : "Vòng 1 • Miễn phí"}] Mục tiêu [${fragName}] (ID=${fragId}): Hiện có ${curOwned}/${goal} (thiếu ${missing}, Min ${minDrop}/trận) | Số ải: ${stages.length}`);

                    let unsyncedGained = 0;
                    const hRes = await huntTargetAcrossStages({
                        client,
                        stages,
                        targetItemId: fragId,
                        needQty: missing,
                        minDrop,
                        allowReset,
                        hireManager,
                        playerState,
                        lineupCsv: activeLineupCsv,
                        getLineupCsv: () => activeLineupCsv,
                        onRefreshExpTeam: () => refreshHerosAndExpLineup("Đổi tướng FULL EXP"),
                        configs,
                        ownedItems,
                        ownedEquips,
                        isEquipDirect: false,
                        onProgress: async ({ matchedQty, totalOwned }) => {
                            unsyncedGained += matchedQty;
                            if (!collectedMap[fragId]) {
                                collectedMap[fragId] = { fragment_id: fragId, name: fragName, gained: 0 };
                            }
                            collectedMap[fragId].gained += matchedQty;

                            if (unsyncedGained >= SYNC_EVERY_FRAGMENTS) {
                                await supabase.updateTargetQty(t.id, totalOwned);
                                unsyncedGained = 0;
                                console.log(`[SB-SYNC] Đã cập nhật tiến độ lên Website: [${fragName}] = ${totalOwned}/${goal}`);
                                await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState });
                            }
                        }
                    });

                    if (hRes.reasonCode === "NO_STAGES" || hRes.allLockedByLevel) {
                        unresettableTargetIds[fragId] = true;
                    }

                    const finalOwned = ownedItems[fragId] || 0;
                    const targetChanged = unsyncedGained > 0 || finalOwned !== curOwned;
                    if (targetChanged) {
                        await supabase.updateTargetQty(t.id, finalOwned);
                        console.log(`[SB-SYNC] Lưu tổng kết [${fragName}] = ${finalOwned}/${goal}`);
                    }

                    if (!hRes.ok) {
                        console.log(`[TARGET-STOP] Dừng mục tiêu [${fragName}] (${allowReset ? "Vòng 2" : "Vòng 1"}): ${hRes.reason}`);
                    }

                    const check = await client.checkStaminaAndDecide(`Sau mục tiêu [${fragName}]`);
                    playerState = check.player;
                    spAfter = playerState.sp;
                    if (targetChanged || hRes.gained > 0 || hRes.refreshCount > 0) {
                        await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState, freshPlayer: check.player });
                    }
                    if (!check.shouldContinue) {
                        stopAll = true;
                        break;
                    }
                    if (hRes.gained > 0) {
                        await refreshHerosAndExpLineup(`Sau mục tiêu [${fragName}]`);
                    }
                }
            }
        }
    }

    // 2. Nếu còn SP -> săn danh sách Mảnh mặc định theo cơ chế 2 vòng thông minh:
    //    - Vòng 1 (Miễn phí - 0 KC): đi hết tất cả các ải mở của TẤT CẢ mảnh mặc định trước.
    //    - Vòng 2 (Làm mới KC): nếu vẫn còn SP, quay lại từ mảnh mặc định đầu tiên để làm mới bằng Kim Cương.
    if (!stopAll && playerState.sp >= MIN_SP_TO_CONTINUE && supabase.hasConfig() && account.id) {
        const defaultList = await supabase.getDefaultFragments(account.id);
        if (defaultList.length === 0) {
            console.log(`[DEFAULT-FRAG] Tài khoản [${label}] chưa cấu hình Mảnh mặc định -> Kết thúc phiên.`);
        } else {
            console.log(`[DEFAULT-FRAG] Còn ${playerState.sp} SP -> Chuyển sang quét ${defaultList.length} mảnh mặc định (2 vòng: miễn phí trước -> làm mới KC sau)...`);
            const unresettableDefaultIds = Object.create(null);

            for (const allowReset of [false, true]) {
                if (stopAll || playerState.sp < MIN_SP_TO_CONTINUE) break;

                const phaseDefaults = defaultList.filter((def) => {
                    const fragId = Number(def.fragment_id);
                    if (allowReset && unresettableDefaultIds[fragId]) return false;
                    return true;
                });

                if (phaseDefaults.length === 0) break;

                const phaseTag = allowReset ? "DEFAULT-PHASE 2/2 - LÀM MỚI KC" : "DEFAULT-PHASE 1/2 - MIỄN PHÍ";
                console.log(`\n[${phaseTag}] Bắt đầu quét ${phaseDefaults.length} mảnh mặc định (SP=${playerState.sp}, ${allowReset ? "cho phép ResetChapter bằng KC" : "chỉ quét lượt miễn phí, 0 KC"})...`);

                for (let idx = 0; idx < phaseDefaults.length; idx++) {
                    if (stopAll || playerState.sp < MIN_SP_TO_CONTINUE) break;

                    const def = phaseDefaults[idx];
                    const fragId = Number(def.fragment_id);
                    const frag = sbCatalogMap[fragId] || configs.itemMap[fragId] || { id: fragId, name: `Mảnh_${fragId}` };
                    const fragName = frag.name || `Mảnh_${fragId}`;
                    const stages = getStagesForCatalogFragment(frag, configs);
                    const beforeOwned = ownedItems[fragId] || 0;
                    const minDrop = Math.max(1, Number(def.min_drop) || 1);

                    console.log(`\n[DEFAULT-HUNT] [${allowReset ? "Vòng 2 • Reset KC" : "Vòng 1 • Miễn phí"}] (#${idx + 1}/${phaseDefaults.length}) Mảnh mặc định [${fragName}] (ID=${fragId}) | Hiện có: ${beforeOwned} | Min ${minDrop}/trận | Số ải: ${stages.length}`);

                    let unsyncedDefaultGained = 0;
                    const hRes = await huntTargetAcrossStages({
                        client,
                        stages,
                        targetItemId: fragId,
                        needQty: 9999,
                        minDrop,
                        allowReset,
                        hireManager,
                        playerState,
                        lineupCsv: activeLineupCsv,
                        getLineupCsv: () => activeLineupCsv,
                        onRefreshExpTeam: () => refreshHerosAndExpLineup("Đổi tướng FULL EXP"),
                        configs,
                        ownedItems,
                        ownedEquips,
                        isEquipDirect: false,
                        onProgress: async ({ matchedQty }) => {
                            unsyncedDefaultGained += matchedQty;
                            if (!collectedMap[fragId]) {
                                collectedMap[fragId] = { fragment_id: fragId, name: fragName, gained: 0 };
                            }
                            collectedMap[fragId].gained += matchedQty;

                            if (unsyncedDefaultGained >= SYNC_EVERY_FRAGMENTS) {
                                unsyncedDefaultGained = 0;
                                await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState });
                            }
                        }
                    });

                    if (hRes.reasonCode === "NO_STAGES" || hRes.allLockedByLevel) {
                        unresettableDefaultIds[fragId] = true;
                    }

                    if (!hRes.ok) {
                        console.log(`[DEFAULT-STOP] Dừng mảnh mặc định [${fragName}] (${allowReset ? "Vòng 2" : "Vòng 1"}): ${hRes.reason}`);
                    }

                    const check = await client.checkStaminaAndDecide(`Sau mảnh mặc định [${fragName}]`);
                    playerState = check.player;
                    spAfter = playerState.sp;
                    if (unsyncedDefaultGained > 0 || hRes.gained > 0 || hRes.refreshCount > 0) {
                        await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState, freshPlayer: check.player });
                    }
                    if (!check.shouldContinue) {
                        stopAll = true;
                        break;
                    }
                    if (hRes.gained > 0) {
                        await refreshHerosAndExpLineup(`Sau mảnh mặc định [${fragName}]`);
                    }
                }
            }
        }
    }

    return { playerState, spAfter, hireNote: hireManager.getSummaryNote() };
}

module.exports = {
    SYNC_EVERY_FRAGMENTS,
    huntTargetAcrossStages,
    syncAccountResourcesSnapshot,
    runHuntTargetsAndDefaults
};
