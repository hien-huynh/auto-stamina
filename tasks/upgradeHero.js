const { MIN_SP_TO_CONTINUE, sleep, buildSmartExpLineup } = require("../core/gameClient");
const { SYNC_EVERY_FRAGMENTS, huntTargetAcrossStages, syncAccountResourcesSnapshot } = require("./huntFragments");

function getSuggestedStagesForEquip(equipId, forgeId, configs) {
    const { itemMap, equipMap, chapterMap } = configs;
    let rawStr = "";
    if (forgeId > 0 && itemMap[forgeId] && itemMap[forgeId].drop_chapters && itemMap[forgeId].drop_chapters !== "0") {
        rawStr = String(itemMap[forgeId].drop_chapters);
    } else if (equipMap[equipId] && equipMap[equipId].drop_chapters && equipMap[equipId].drop_chapters !== "0") {
        rawStr = String(equipMap[equipId].drop_chapters);
    }
    if (!rawStr || rawStr === "0") return [];
    const seen = Object.create(null);
    const out = [];
    for (const s of rawStr.split("/")) {
        const cid = Number(s.trim());
        if (cid > 0 && chapterMap[cid] && !seen[cid]) {
            seen[cid] = true;
            out.push(cid);
        }
    }
    return out;
}

async function feedHeroExpBooks({ client, hero, targetLv, teamLv, configs, ownedItems, refreshHeros }) {
    const heroId = Number(hero.hero_id || hero.id) || 0;
    const heroName = (configs.heroMap[heroId] && configs.heroMap[heroId].name) || `Hero_${heroId}`;
    if (teamLv > 0 && targetLv > teamLv) {
        return { ok: false, reason: `Cấp đội hiện tại (Lv.${teamLv}) chưa đủ để nâng [${heroName}] lên Lv.${targetLv}` };
    }
    const books = Array.isArray(configs.expBooks) ? configs.expBooks : [];
    if (!books.length) {
        return { ok: false, reason: "Thiếu danh sách sách EXP trong ConfigData" };
    }

    let curHero = hero;
    let guard = 0;
    while ((Number(curHero.lv || curHero.level) || 1) < targetLv && guard < 40) {
        guard++;
        const curLv = Number(curHero.lv || curHero.level) || 1;
        const curExp = Number(curHero.exp) || 0;
        const maxExp = Number(configs.heroLevelMap && configs.heroLevelMap[curLv]) || 0;
        const needExp = Math.max(1, maxExp - curExp);

        let usedAny = false;
        for (const bk of books) {
            const owned = Number(ownedItems[bk.id]) || 0;
            if (owned <= 0) continue;

            let qty = Math.ceil(needExp / bk.addExp);
            if (qty > owned) qty = owned;
            if (qty <= 0) qty = 1;

            const uRes = await client.postRpc("UseItem", [bk.id, heroId, qty]);
            if (uRes.ok) {
                usedAny = true;
                ownedItems[bk.id] = Math.max(0, owned - qty);
                const freshList = await refreshHeros();
                const updated = freshList.find((x) => Number(x.hero_id || x.id) === heroId);
                if (updated) curHero = updated;
                console.log(`[TANG-BAC] [EXP-BOOK] Dùng ${qty} ${bk.name} (+${bk.addExp} EXP) cho [${heroName}] -> Lv.${Number(curHero.lv || curHero.level) || curLv}/${targetLv}`);
                await sleep(180);
                break;
            }
        }

        if (!usedAny) {
            return { ok: false, hero: curHero, reason: `Hết sách EXP để nâng [${heroName}] lên Lv.${targetLv} (hiện Lv.${Number(curHero.lv || curHero.level) || 1})` };
        }
    }

    return { ok: (Number(curHero.lv || curHero.level) || 1) >= targetLv, hero: curHero };
}

async function runPriorityUpgradeHeroQueue({
    client,
    account,
    configs,
    supabase,
    playerState,
    heros = [],
    lineupCsv,
    ownedItems,
    ownedEquips,
    collectedMap
}) {
    const rawQueue = Array.isArray(account && account.upgrade_hero_queue) ? account.upgrade_hero_queue : [];
    const queue = rawQueue
        .map((x) => ({
            hero_id: Number(x && (x.hero_id || x.id)) || 0,
            steps: Math.max(0, Number(x && x.steps) || 0),
            added_at: (x && x.added_at) || new Date().toISOString()
        }))
        .filter((x) => x.hero_id > 0 && x.steps > 0);

    if (queue.length === 0) {
        return { playerState, spAfter: playerState.sp, summary: "", upgradedCount: 0 };
    }

    const label = account.label || account.game_user || "Standalone";
    const preferredExpIds = Array.isArray(account && account.exp_hero_ids)
        ? account.exp_hero_ids.map((id) => Number(id) || 0).filter(Boolean).slice(0, 5)
        : [];
    let currentHeros = Array.isArray(heros) ? heros : [];
    let activeLineupCsv = lineupCsv;
    let lastLoggedLineup = "";

    function computeExpLineup(reasonLabel = "Tăng bậc") {
        if (!currentHeros.length) return activeLineupCsv;
        const res = buildSmartExpLineup(currentHeros, {
            teamLv: playerState.teamLv,
            heroLevelMap: configs.heroLevelMap,
            heroMap: configs.heroMap,
            preferredIds: preferredExpIds
        });
        if (res.lineupCsv) activeLineupCsv = res.lineupCsv;
        if (activeLineupCsv && activeLineupCsv !== lastLoggedLineup) {
            lastLoggedLineup = activeLineupCsv;
            const names = res.picked.map((h) => {
                const hid = Number(h.hero_id || h.id) || 0;
                const nm = (configs.heroMap[hid] && configs.heroMap[hid].name) || `Hero_${hid}`;
                return `${nm}(Lv.${Number(h.lv || h.level) || 0})`;
            });
            console.log(`[TANG-BAC] [EXP-TEAM] (${reasonLabel}) Đội hình đi ải: ${names.join(", ")}`);
        }
        return activeLineupCsv;
    }

    async function refreshHeros() {
        try {
            const hRes = await client.postRpc("GetHeros", []);
            if (hRes.ok && hRes.data && hRes.data.heros) {
                const fresh = Object.values(hRes.data.heros).filter(Boolean);
                if (fresh.length > 0) currentHeros = fresh;
            }
        } catch (_e) {}
        computeExpLineup("Cập nhật EXP");
        return currentHeros;
    }

    async function persistQueue() {
        const alive = queue.filter((x) => x.steps > 0);
        if (supabase.hasConfig() && account.id) {
            await supabase.updateUpgradeHeroQueue(account.id, alive);
        }
    }

    computeExpLineup("Bắt đầu luồng Tăng Bậc");
    console.log(`\n[TANG-BAC] Tài khoản [${label}] có ${queue.length} tướng ưu tiên tăng bậc -> Chạy luồng Tăng Bậc trước!`);

    const upgradedLogs = [];
    let totalUpgraded = 0;
    let stopByNoSp = false;

    for (const entry of queue) {
        if (stopByNoSp) break;
        const heroId = entry.hero_id;
        let hero = currentHeros.find((h) => Number(h.hero_id || h.id) === heroId);
        const heroName = (configs.heroMap[heroId] && configs.heroMap[heroId].name) || `Hero_${heroId}`;

        if (!hero) {
            console.log(`[TANG-BAC] Không tìm thấy tướng [${heroName}] (ID=${heroId}) trong tài khoản -> Bỏ qua.`);
            continue;
        }

        const initialSteps = entry.steps;
        let doneForHero = 0;
        console.log(`[TANG-BAC] === Bắt đầu tăng bậc [${heroName}] | Mục tiêu: +${initialSteps} bậc | Hiện: Bậc ${Number(hero.quality) || 1}, Lv.${Number(hero.lv || hero.level) || 1} ===`);

        while (entry.steps > 0 && !stopByNoSp) {
            hero = currentHeros.find((h) => Number(h.hero_id || h.id) === heroId) || hero;
            const curQ = Number(hero.quality) || 1;
            const qCfg = configs.heroQualityMap[`${heroId}_${curQ}`];
            if (!qCfg) {
                console.log(`[TANG-BAC] [${heroName}] đã đạt bậc tối đa (Bậc ${curQ}) -> Xóa khỏi hàng đợi tăng bậc.`);
                entry.steps = 0;
                await persistQueue();
                break;
            }

            // 1. Kiểm tra 6 ô thuật của bậc hiện tại & cấp tối thiểu cần thiết
            let maxNeedLv = 0;
            const missingSlots = [];
            for (let slotIdx = 1; slotIdx <= 6; slotIdx++) {
                const eqId = Number(qCfg[`equip_${slotIdx}`]) || 0;
                if (!eqId) continue;
                const eqCfg = configs.equipMap[eqId];
                const eqLv = (eqCfg && Number(eqCfg.level)) || 0;
                if (eqLv > maxNeedLv) maxNeedLv = eqLv;
                if (!Number(hero[`equip_${slotIdx}`])) {
                    missingSlots.push({ slotIdx, eqId, eqCfg });
                }
            }

            // 2. Nâng cấp tướng bằng sách EXP nếu chưa đủ cấp học hết 6 thuật
            const curLv = Number(hero.lv || hero.level) || 1;
            if (curLv < maxNeedLv) {
                console.log(`[TANG-BAC] [${heroName}] Bậc ${curQ} cần tối thiểu Lv.${maxNeedLv} (hiện Lv.${curLv}) -> Dùng sách EXP...`);
                const lvRes = await feedHeroExpBooks({
                    client,
                    hero,
                    targetLv: maxNeedLv,
                    teamLv: playerState.teamLv,
                    configs,
                    ownedItems,
                    refreshHeros
                });
                if (lvRes.hero) hero = lvRes.hero;
                if (!lvRes.ok) {
                    console.log(`[TANG-BAC] [STOP-LV] ${lvRes.reason}`);
                    break;
                }
            }

            // 3. Săn mảnh / ghép / học từng thuật còn thiếu trong 6 ô (giữ nguyên 100% cơ chế & delay của huntTargetAcrossStages)
            let equipFailed = false;
            for (const slot of missingSlots) {
                const { slotIdx, eqId, eqCfg } = slot;
                const eqName = (eqCfg && eqCfg.name) || `Equip_${eqId}`;
                const forgeId = (eqCfg && Number(eqCfg.forge_id)) || 0;
                const forgeAmt = (eqCfg && Number(eqCfg.forge_amount)) || 1;

                let haveEquip = Number(ownedEquips[eqId]) || 0;
                if (haveEquip <= 0) {
                    if (forgeId > 0) {
                        const haveFrag = Number(ownedItems[forgeId]) || 0;
                        const missingFrag = Math.max(0, forgeAmt - haveFrag);
                        if (missingFrag > 0) {
                            const stages = getSuggestedStagesForEquip(eqId, forgeId, configs);
                            console.log(`[TANG-BAC] [HUNT-FRAG] [${heroName}] thiếu [${eqName}] (cần ${missingFrag} mảnh ID=${forgeId}) | Ải gợi ý: ${stages.length}`);
                            let unsyncedUpgGained = 0;
                            const hRes = await huntTargetAcrossStages({
                                client,
                                stages,
                                targetItemId: forgeId,
                                needQty: missingFrag,
                                minDrop: 1,
                                playerState,
                                lineupCsv: activeLineupCsv,
                                getLineupCsv: () => activeLineupCsv,
                                onRefreshExpTeam: () => refreshHeros(),
                                configs,
                                ownedItems,
                                ownedEquips,
                                isEquipDirect: false,
                                onProgress: async ({ matchedQty }) => {
                                    unsyncedUpgGained += matchedQty;
                                    const fragName = (configs.itemMap[forgeId] && configs.itemMap[forgeId].name) || eqName;
                                    if (!collectedMap[forgeId]) {
                                        collectedMap[forgeId] = { fragment_id: forgeId, name: fragName, gained: 0 };
                                    }
                                    collectedMap[forgeId].gained += matchedQty;

                                    if (unsyncedUpgGained >= SYNC_EVERY_FRAGMENTS) {
                                        unsyncedUpgGained = 0;
                                        await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState });
                                    }
                                }
                            });
                            if (unsyncedUpgGained > 0 || hRes.refreshCount > 0) {
                                await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState });
                            }
                            if (!hRes.ok) {
                                console.log(`[TANG-BAC] [STOP-HUNT] Không săn đủ mảnh [${eqName}]: ${hRes.reason}`);
                                if (hRes.reasonCode === "NO_SP") stopByNoSp = true;
                                equipFailed = true;
                                break;
                            }
                        }

                        // Đủ mảnh -> Ghép thuật bằng UseItem([forgeId, 0, 0])
                        const compRes = await client.postRpc("UseItem", [forgeId, 0, 0]);
                        if (!compRes.ok) {
                            console.log(`[TANG-BAC] [ERR] Ghép thuật [${eqName}] thất bại: ${compRes.error}`);
                            equipFailed = true;
                            break;
                        }
                        ownedItems[forgeId] = Math.max(0, (Number(ownedItems[forgeId]) || 0) - forgeAmt);
                        ownedEquips[eqId] = (Number(ownedEquips[eqId]) || 0) + 1;
                        haveEquip = ownedEquips[eqId];
                        console.log(`[TANG-BAC] [COMPOSE-OK] Đã ghép xong thuật [${eqName}]!`);
                        await sleep(200);
                    } else {
                        const stages = getSuggestedStagesForEquip(eqId, 0, configs);
                        console.log(`[TANG-BAC] [HUNT-EQUIP] [${heroName}] thiếu [${eqName}] (rơi trực tiếp) | Ải gợi ý: ${stages.length}`);
                        const hRes = await huntTargetAcrossStages({
                            client,
                            stages,
                            targetItemId: eqId,
                            needQty: 1,
                            minDrop: 1,
                            playerState,
                            lineupCsv: activeLineupCsv,
                            getLineupCsv: () => activeLineupCsv,
                            onRefreshExpTeam: () => refreshHeros(),
                            configs,
                            ownedItems,
                            ownedEquips,
                            isEquipDirect: true,
                            onProgress: async ({ matchedQty }) => {
                                if (!collectedMap[eqId]) {
                                    collectedMap[eqId] = { fragment_id: eqId, name: eqName, gained: 0 };
                                }
                                collectedMap[eqId].gained += matchedQty;
                            }
                        });
                        if (hRes.gained > 0 || hRes.refreshCount > 0) {
                            await syncAccountResourcesSnapshot({ client, account, configs, supabase, playerState });
                        }
                        if (!hRes.ok) {
                            console.log(`[TANG-BAC] [STOP-HUNT] Không săn được [${eqName}]: ${hRes.reason}`);
                            if (hRes.reasonCode === "NO_SP") stopByNoSp = true;
                            equipFailed = true;
                            break;
                        }
                        haveEquip = Number(ownedEquips[eqId]) || 1;
                    }
                }

                // Học thuật vào ô slotIdx
                const learnRes = await client.postRpc("LearnEquip", [eqId, heroId, slotIdx]);
                if (!learnRes.ok) {
                    console.log(`[TANG-BAC] [ERR] Học thuật [${eqName}] ô #${slotIdx} thất bại: ${learnRes.error}`);
                    equipFailed = true;
                    break;
                }
                ownedEquips[eqId] = Math.max(0, (Number(ownedEquips[eqId]) || 1) - 1);
                hero[`equip_${slotIdx}`] = 1;
                console.log(`[TANG-BAC] [LEARN-OK] Đã học thuật ô #${slotIdx}: [${eqName}] cho [${heroName}]!`);
                await sleep(200);
            }

            if (equipFailed || stopByNoSp) break;

            // 4. Đủ 6 thuật -> Tăng bậc (UpgradeQuality)
            const upgRes = await client.postRpc("UpgradeQuality", [heroId]);
            if (!upgRes.ok) {
                console.log(`[TANG-BAC] [ERR] Tăng bậc [${heroName}] thất bại: ${upgRes.error}`);
                break;
            }

            doneForHero++;
            totalUpgraded++;
            entry.steps = Math.max(0, entry.steps - 1);
            await refreshHeros();
            await persistQueue();
            playerState = await client.fetchPlayerState();

            const promotedHero = currentHeros.find((h) => Number(h.hero_id || h.id) === heroId);
            const newQ = (promotedHero && Number(promotedHero.quality)) || (curQ + 1);
            console.log(`[TANG-BAC] [UPGRADE-OK] [${heroName}] ĐÃ TĂNG BẬC: Bậc ${curQ} -> Bậc ${newQ} (+${doneForHero}/${initialSteps} bậc, còn ${entry.steps} bậc) | SP còn: ${playerState.sp}`);
            await sleep(300);

            if (playerState.sp < MIN_SP_TO_CONTINUE && entry.steps > 0) {
                // Vẫn thử kiểm tra bậc tiếp theo phòng trường hợp túi đã có sẵn đủ 6 thuật
                const nextCfg = configs.heroQualityMap[`${heroId}_${newQ}`];
                let canFinishWithoutSp = Boolean(nextCfg);
                if (nextCfg) {
                    for (let slotIdx = 1; slotIdx <= 6; slotIdx++) {
                        const eqId = Number(nextCfg[`equip_${slotIdx}`]) || 0;
                        if (!eqId) continue;
                        const eqCfg = configs.equipMap[eqId];
                        const fId = (eqCfg && Number(eqCfg.forge_id)) || 0;
                        const fAmt = (eqCfg && Number(eqCfg.forge_amount)) || 1;
                        if ((Number(ownedEquips[eqId]) || 0) <= 0 && !(fId > 0 && (Number(ownedItems[fId]) || 0) >= fAmt)) {
                            canFinishWithoutSp = false;
                            break;
                        }
                    }
                }
                if (!canFinishWithoutSp) {
                    stopByNoSp = true;
                    break;
                }
            }
        }

        if (doneForHero > 0) {
            upgradedLogs.push(`${heroName} +${doneForHero} bậc`);
        }
    }

    playerState = await client.fetchPlayerState();
    const summary = upgradedLogs.length > 0 ? ` | Tăng bậc: ${upgradedLogs.join(", ")}` : "";
    return { playerState, spAfter: playerState.sp, summary, upgradedCount: totalUpgraded };
}

module.exports = {
    runPriorityUpgradeHeroQueue
};
