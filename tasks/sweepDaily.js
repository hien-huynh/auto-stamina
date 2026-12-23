const { sleep } = require("../core/gameClient");

const SWEEP_ACTION_DELAY_MS = 1000;   // 1s giữa mỗi lần càn quét
const SECTION_DELAY_MS = 3000;        // 3s giữa các khu vực khi Càn Quét Tất Cả
const DEFAULT_SWEEP_TICKET_ID = 40010; // Thẻ Càn Quét (ConfigData.json)

const SAN_BAT_GROUPS = [
    { name: "Vũ Chi Cốc", stages: [55039, 55038, 55037, 55036, 55035, 55034, 55033, 55032, 55031] },
    { name: "Rừng Khủng Bố", stages: [55049, 55048, 55047, 55046, 55045, 55044, 55043, 55042, 55041] }
];

const THI_LUYEN_GROUPS = [
    { name: "Thác Chân Thật", stages: [55009, 55008, 55007, 55006, 55005, 55004, 55003, 55002, 55001] },
    { name: "Thần Điện Cóc", stages: [55019, 55018, 55017, 55016, 55015, 55014, 55013, 55012, 55011] },
    { name: "Đội Nữ Ninja", stages: [55029, 55028, 55027, 55026, 55025, 55024, 55023, 55022, 55021] }
];

const VI_THU_GROUPS = [
    "Nhất Vĩ", "Nhị Vĩ", "Tam Vĩ", "Tứ Vĩ", "Ngũ Vĩ", "Lục Vĩ", "Thất Vĩ", "Bát Vĩ", "Cửu Vĩ"
].map((name, idx) => {
    const base = 55050 + idx * 10;
    return { name, stages: [7, 6, 5, 4, 3, 2, 1].map((t) => base + t) };
});

function isZoneExhaustedError(errMsg) {
    const low = String(errMsg || "").toLowerCase();
    return (
        low.includes("hết lượt") ||
        low.includes("lượt khiêu chiến") ||
        low.includes("số lần") ||
        low.includes("không mở") ||
        low.includes("chưa mở ngày") ||
        low.includes("thời gian") ||
        low.includes("làm lạnh") ||
        low.includes("cd") ||
        low.includes("thể lực") ||
        low.includes("sp") ||
        low.includes("thẻ") ||
        low.includes("vé") ||
        low.includes("kim cương")
    );
}

function getSweepCosts(configs) {
    const gv = (configs && configs.globalVarMap) || {};
    return {
        specialItemId: Number(gv.SWEEP_SPECIAL_COST_ITEM_ID) || DEFAULT_SWEEP_TICKET_ID,
        specialItemCost: Math.max(1, Number(gv.SWEEP_SPECIAL_COST_ITEM_NUM) || 10),
        ninjaItemId: Number(gv.SWEEP_NINJA_COST_ITEM_ID) || DEFAULT_SWEEP_TICKET_ID,
        ninjaItemCost: Math.max(1, Number(gv.SWEEP_NINJA_COST_ITEM_NUM) || 1)
    };
}

async function createTicketTracker(client, ownedItems = null) {
    const counts = Object.create(null);

    if (ownedItems && typeof ownedItems === "object") {
        for (const k of Object.keys(ownedItems)) {
            counts[Number(k)] = Number(ownedItems[k]) || 0;
        }
    } else {
        // Fail-closed: nếu gọi BagInfo lỗi thì coi như 0 thẻ để tuyệt đối không trừ Kim Cương
        const bagRes = await client.postRpc("BagInfo", []);
        if (bagRes.ok && bagRes.data && bagRes.data.items) {
            for (const key in bagRes.data.items) {
                const it = bagRes.data.items[key];
                if (it && it.item_id) counts[Number(it.item_id)] = Number(it.amount) || 0;
            }
        }
    }

    return {
        outOfTickets: false,
        stopReason: "",
        get(itemId) {
            return Number(counts[Number(itemId)]) || 0;
        },
        hasEnough(itemId, need) {
            return this.get(itemId) >= Number(need);
        },
        consume(itemId, used) {
            const id = Number(itemId);
            counts[id] = Math.max(0, this.get(id) - Number(used));
        },
        async refreshFromBag() {
            const bagRes = await client.postRpc("BagInfo", []);
            if (!bagRes.ok || !bagRes.data || !bagRes.data.items) return false;
            const fresh = Object.create(null);
            for (const key in bagRes.data.items) {
                const it = bagRes.data.items[key];
                if (it && it.item_id) fresh[Number(it.item_id)] = Number(it.amount) || 0;
            }
            for (const k of Object.keys(counts)) delete counts[k];
            for (const k of Object.keys(fresh)) counts[Number(k)] = fresh[Number(k)];
            return true;
        },
        markOutOfTickets(tag, itemId, need) {
            this.outOfTickets = true;
            this.stopReason = `Hết Thẻ Càn Quét (còn ${this.get(itemId)}, cần ${need}) -> Dừng mọi tác vụ để không dùng Kim Cương`;
            console.log(`[${tag}] [AN TOÀN KC] ${this.stopReason}!`);
        }
    };
}

async function fetchSpecialChapterStars(client) {
    const starMap = Object.create(null);
    const cRes = await client.postRpc("ChapterInfo", []);
    if (!cRes.ok || !cRes.data || !cRes.data.chapters) return starMap;

    for (const diffKey of ["4", "5", "8"]) {
        const list = cRes.data.chapters[diffKey];
        if (!Array.isArray(list)) continue;
        for (const row of list) {
            if (row && row.chapter_id) {
                starMap[Number(row.chapter_id)] = Number(row.star) || 0;
            }
        }
    }
    return starMap;
}

async function sweepSpecialGroups({ client, configs, playerState, starMap, ticketState, sweepCosts, tag, diffCode, groups }) {
    const { chapterMap } = configs;
    const { specialItemId, specialItemCost } = sweepCosts;
    let totalSweeps = 0;

    if (ticketState.outOfTickets) return { totalSweeps: 0 };

    console.log(`\n[${tag}] Bắt đầu Càn Quét (SweepSpecial, diff=${diffCode}) từ ải cao xuống thấp | Thẻ hiện có: ${ticketState.get(specialItemId)} (tốn ${specialItemCost}/lần)...`);

    if (!ticketState.hasEnough(specialItemId, specialItemCost)) {
        ticketState.markOutOfTickets(tag, specialItemId, specialItemCost);
        return { totalSweeps: 0 };
    }

    for (const grp of groups) {
        if (ticketState.outOfTickets) break;

        const validStages = grp.stages.filter((stId) => Boolean(chapterMap[stId]));
        if (validStages.length === 0) continue;

        // Ưu tiên danh sách ải đã có 3 sao từ cao xuống thấp; nếu ChapterInfo không trả về thì dò từ cao xuống thấp theo cấp độ
        const threeStarStages = validStages.filter((stId) => (starMap[stId] || 0) >= 3);
        const candidates = threeStarStages.length > 0
            ? threeStarStages
            : validStages.filter((stId) => playerState.teamLv >= (Number(chapterMap[stId].lv_limit) || 1));

        if (candidates.length === 0) {
            console.log(`[${tag}] ${grp.name}: Chưa có ải nào đủ điều kiện càn quét -> Bỏ qua.`);
            continue;
        }

        let zoneSweeps = 0;
        let lockedStageFound = false;

        for (const stId of candidates) {
            if (ticketState.outOfTickets) break;

            const ch = chapterMap[stId];
            const reqLv = Number(ch.lv_limit) || 1;
            const spCost = Number(ch.cost_sp) || 0;

            if (playerState.teamLv < reqLv) continue;
            if (spCost > 0 && playerState.sp < spCost) {
                console.log(`[${tag}] ${grp.name} (ải ${stId}): Không đủ thể lực (${playerState.sp}/${spCost}) -> Dừng khu vực.`);
                break;
            }

            // Thử càn quét ải cao nhất này; nếu thành công thì càn quét lặp lại đến khi hết lượt hoặc hết Thẻ Càn Quét
            let guard = 0;
            while (guard < 20) {
                guard++;
                if (!ticketState.hasEnough(specialItemId, specialItemCost)) {
                    ticketState.markOutOfTickets(tag, specialItemId, specialItemCost);
                    lockedStageFound = true;
                    break;
                }
                if (spCost > 0 && playerState.sp < spCost) {
                    console.log(`[${tag}] ${grp.name} (ải ${stId}): Hết thể lực (${playerState.sp}/${spCost}) -> Dừng.`);
                    lockedStageFound = true;
                    break;
                }

                const sRes = await client.postRpc("SweepSpecial", [stId, diffCode, 1]);
                if (sRes.ok) {
                    lockedStageFound = true;
                    zoneSweeps++;
                    totalSweeps++;
                    ticketState.consume(specialItemId, specialItemCost);
                    if (spCost > 0) playerState.sp = Math.max(0, playerState.sp - spCost);
                    console.log(`[${tag}] Càn quét thành công ${grp.name} - ải ${stId} (${ch.name}) | Lần #${zoneSweeps} | Thẻ còn: ${ticketState.get(specialItemId)} | SP còn ~${playerState.sp}`);
                    await sleep(SWEEP_ACTION_DELAY_MS);
                    continue;
                }

                const errMsg = sRes.error || "lỗi";
                if (zoneSweeps > 0) {
                    console.log(`[${tag}] ${grp.name} (ải ${stId}) dừng càn quét sau ${zoneSweeps} lần: ${errMsg}`);
                    lockedStageFound = true;
                } else if (isZoneExhaustedError(errMsg)) {
                    console.log(`[${tag}] ${grp.name} (ải ${stId}) không thể càn quét (${errMsg}) -> Chuyển khu vực tiếp theo.`);
                    lockedStageFound = true;
                } else {
                    console.log(`[${tag}] ${grp.name} ải ${stId} chưa càn quét được (${errMsg}) -> Thử ải thấp hơn...`);
                    await sleep(SWEEP_ACTION_DELAY_MS);
                }
                break;
            }

            if (lockedStageFound) break;
        }
    }

    console.log(`[${tag}] Hoàn tất: Tổng ${totalSweeps} lần càn quét | Thẻ còn: ${ticketState.get(specialItemId)}.`);
    return { totalSweeps };
}

async function sweepSanBat(client, configs, playerState, starMap, ticketState, sweepCosts) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        ticketState,
        sweepCosts,
        tag: "SWEEP-SAN-BAT",
        diffCode: 5,
        groups: SAN_BAT_GROUPS
    });
}

async function sweepThiLuyen(client, configs, playerState, starMap, ticketState, sweepCosts) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        ticketState,
        sweepCosts,
        tag: "SWEEP-THI-LUYEN",
        diffCode: 4,
        groups: THI_LUYEN_GROUPS
    });
}

async function sweepViThu(client, configs, playerState, starMap, ticketState, sweepCosts) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        ticketState,
        sweepCosts,
        tag: "SWEEP-VI-THU",
        diffCode: 8,
        groups: VI_THU_GROUPS
    });
}

async function sweepTranhBa(client, ticketState, sweepCosts) {
    const TAG = "SWEEP-TRANH-BA";
    const { ninjaItemId, ninjaItemCost } = sweepCosts;

    if (ticketState.outOfTickets) {
        return { totalSweeps: 0, totalBoxes: 0, resetDone: false };
    }

    console.log(`\n[${TAG}] Bắt đầu kiểm tra & Càn Quét Nhẫn Giới Tranh Bá (SweepNinja) | Thẻ hiện có: ${ticketState.get(ninjaItemId)} (tốn ${ninjaItemCost}/lần)...`);

    let totalSweeps = 0;
    let totalBoxes = 0;
    let resetDone = false;

    async function fetchNinjaState() {
        const [nfRes, dgRes] = await Promise.all([
            client.postRpc("NinjaFightInfo", []),
            client.postRpc("DailyGet", ["NINJA_FIGHT_RESET_COUNT"])
        ]);
        if (!nfRes.ok || !nfRes.data) {
            return { ok: false, error: nfRes.error || "Lỗi NinjaFightInfo" };
        }
        const nf = nfRes.data.ninjaFight || null;
        const waves = Array.isArray(nfRes.data.fightWaves) ? nfRes.data.fightWaves : [];
        const resetUsed = (dgRes.ok && dgRes.data && dgRes.data.value !== undefined)
            ? (Number(dgRes.data.value) || 0)
            : 1;
        const remainReset = Math.max(0, 1 - resetUsed);
        return {
            ok: true,
            ninjaFight: nf,
            difficult: nf ? (Number(nf.difficult) || 1) : 1,
            hasPass3: Number(nfRes.data.hasPass3) || 0,
            waves,
            remainReset
        };
    }

    async function openAllPendingBoxes(waves, roundLabel) {
        let opened = 0;
        const sorted = waves.slice().sort((a, b) => Number(a.wave) - Number(b.wave));
        for (const w of sorted) {
            if (w && Number(w.is_win) === 1 && Number(w.has_pick) === 0) {
                const waveNum = Number(w.wave);
                const bRes = await client.postRpc("OpenNinjaFightBox", [waveNum]);
                if (bRes.ok) {
                    opened++;
                    totalBoxes++;
                    console.log(`[${TAG}] [${roundLabel}] Đã nhận thưởng rương tầng ${waveNum}/15!`);
                } else {
                    console.log(`[${TAG}] [${roundLabel}] Lỗi mở rương tầng ${waveNum}: ${bRes.error || "lỗi"}`);
                }
                await sleep(350);
            }
        }
        return opened;
    }

    async function sweepOneRound(roundLabel) {
        for (let step = 1; step <= 20; step++) {
            const st = await fetchNinjaState();
            if (!st.ok) {
                console.log(`[${TAG}] [${roundLabel}] Không đọc được trạng thái: ${st.error}`);
                return { completed: false, state: st };
            }

            // Nếu tài khoản chưa khởi tạo vòng nào -> kiểm tra còn thẻ trước rồi mới khởi tạo độ khó Khó (3)
            if (!st.ninjaFight) {
                if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                    ticketState.markOutOfTickets(TAG, ninjaItemId, ninjaItemCost);
                    return { completed: false, state: st };
                }
                console.log(`[${TAG}] [${roundLabel}] Chưa có vòng Tranh Bá -> Tạo mới ở độ khó Khó (3)...`);
                const initRes = await client.postRpc("ResetNinjaFight", [3]);
                if (!initRes.ok) {
                    await client.postRpc("ResetNinjaFight", [1]);
                }
                await sleep(500);
                continue;
            }

            // 1. Mở hết các rương đang chờ nhận thưởng (miễn phí, không tốn thẻ)
            const opened = await openAllPendingBoxes(st.waves, roundLabel);

            // 2. Kiểm tra đã max 15/15 ải chưa
            const isMaxWaves = st.waves.length >= 15 && st.waves.every((w) => Number(w.is_win) === 1);
            if (isMaxWaves) {
                if (opened > 0) {
                    const postSt = await fetchNinjaState();
                    if (postSt.ok) await openAllPendingBoxes(postSt.waves, roundLabel);
                }
                console.log(`[${TAG}] [${roundLabel}] Đã hoàn tất 15/15 ải & nhận hết thưởng!`);
                return { completed: true, state: st };
            }

            // 3. Kiểm tra tuyệt đối Thẻ Càn Quét trước khi gọi SweepNinja để KHÔNG trừ Kim Cương
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                await ticketState.refreshFromBag();
                if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                    ticketState.markOutOfTickets(TAG, ninjaItemId, ninjaItemCost);
                    return { completed: false, state: st };
                }
            }

            // 4. Chưa max ải & còn đủ Thẻ -> Gọi SweepNinja để càn quét
            const sRes = await client.postRpc("SweepNinja", []);
            if (!sRes.ok) {
                console.log(`[${TAG}] [${roundLabel}] SweepNinja dừng: ${sRes.error || "không thể càn quét thêm"}`);
                return { completed: false, state: st };
            }

            totalSweeps++;
            ticketState.consume(ninjaItemId, ninjaItemCost);
            console.log(`[${TAG}] [${roundLabel}] Càn quét SweepNinja thành công (lần #${totalSweeps}) | Thẻ còn: ${ticketState.get(ninjaItemId)} -> Kiểm tra & nhận thưởng...`);
            await sleep(SWEEP_ACTION_DELAY_MS);
        }
        return { completed: false, state: null };
    }

    // Vòng 1: Quét & nhận thưởng hết vòng hiện tại
    const round1 = await sweepOneRound("Vòng 1");

    // Nếu đã max ải và chưa hết thẻ -> kiểm tra lượt làm mới; nếu còn thì Reset độ khó Khó (3) rồi quét tiếp Vòng 2
    if (round1.completed && !ticketState.outOfTickets) {
        const mid = await fetchNinjaState();
        if (mid.ok && mid.remainReset > 0) {
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                await ticketState.refreshFromBag();
            }
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                ticketState.markOutOfTickets(TAG, ninjaItemId, ninjaItemCost);
            } else {
                console.log(`[${TAG}] Đã max 15/15 ải & còn ${mid.remainReset} lượt làm mới -> ResetNinjaFight([3]) (Độ khó: Khó)...`);
                const rstRes = await client.postRpc("ResetNinjaFight", [3]);
                if (rstRes.ok) {
                    resetDone = true;
                    await sleep(SWEEP_ACTION_DELAY_MS);
                    await sweepOneRound("Vòng 2 (Khó)");
                } else {
                    console.log(`[${TAG}] Không thể làm mới Tranh Bá ở độ khó Khó (3): ${rstRes.error || "lỗi"}`);
                }
            }
        } else {
            console.log(`[${TAG}] Đã hết lượt làm mới Tranh Bá trong ngày (remainReset=${mid.ok ? mid.remainReset : 0}).`);
        }
    }

    console.log(`[${TAG}] Tổng kết: ${totalSweeps} lần SweepNinja | Mở ${totalBoxes} rương${resetDone ? " | Đã làm mới độ khó Khó" : ""} | Thẻ còn: ${ticketState.get(ninjaItemId)}.`);
    return { totalSweeps, totalBoxes, resetDone };
}

async function runSweepTask(client, configs, playerState, mode, ownedItems = null) {
    const sweepCosts = getSweepCosts(configs);
    const ticketState = await createTicketTracker(client, ownedItems);
    const needSpecial = mode === "sweep_all" || mode === "sweep_san_bat" || mode === "sweep_thi_luyen" || mode === "sweep_vi_thu";
    const starMap = needSpecial ? await fetchSpecialChapterStars(client) : Object.create(null);

    console.log(`[SWEEP] Khởi chạy mode=${mode} | Thẻ Càn Quét hiện có (ID ${sweepCosts.specialItemId}): ${ticketState.get(sweepCosts.specialItemId)} | Chế độ an toàn: TUYỆT ĐỐI KHÔNG DÙNG KC.`);

    const tasks = [];
    if (mode === "sweep_all" || mode === "sweep_san_bat") {
        tasks.push({
            name: "Rừng Săn Bắt",
            run: async () => {
                const r = await sweepSanBat(client, configs, playerState, starMap, ticketState, sweepCosts);
                return `Rừng: ${r.totalSweeps}`;
            }
        });
    }
    if (mode === "sweep_all" || mode === "sweep_thi_luyen") {
        tasks.push({
            name: "Thí Luyện",
            run: async () => {
                const r = await sweepThiLuyen(client, configs, playerState, starMap, ticketState, sweepCosts);
                return `Thí luyện: ${r.totalSweeps}`;
            }
        });
    }
    if (mode === "sweep_all" || mode === "sweep_vi_thu") {
        tasks.push({
            name: "Vĩ Thú",
            run: async () => {
                const r = await sweepViThu(client, configs, playerState, starMap, ticketState, sweepCosts);
                return `Vĩ thú: ${r.totalSweeps}`;
            }
        });
    }
    if (mode === "sweep_all" || mode === "sweep_tranh_ba") {
        tasks.push({
            name: "Tranh Bá",
            run: async () => {
                const r = await sweepTranhBa(client, ticketState, sweepCosts);
                return `Tranh bá: ${r.totalSweeps} quét/${r.totalBoxes} rương${r.resetDone ? " (+Reset Khó)" : ""}`;
            }
        });
    }

    const parts = [];
    for (let i = 0; i < tasks.length; i++) {
        if (ticketState.outOfTickets) {
            console.log(`[SWEEP] Đã hết Thẻ Càn Quét -> Bỏ qua khu vực [${tasks[i].name}] và dừng mọi tác vụ.`);
            break;
        }
        if (i > 0 && mode === "sweep_all") {
            console.log(`[SWEEP] Nghỉ ${SECTION_DELAY_MS / 1000}s trước khi chuyển sang khu vực [${tasks[i].name}]...`);
            await sleep(SECTION_DELAY_MS);
        }
        const partLabel = await tasks[i].run();
        parts.push(partLabel);
        if (ticketState.outOfTickets) {
            console.log(`[SWEEP] Dừng toàn bộ tác vụ càn quét do hết Thẻ Càn Quét (tuyệt đối không dùng Kim Cương).`);
            break;
        }
    }

    const freshPlayer = await client.fetchPlayerState();
    const ticketSuffix = ticketState.outOfTickets
        ? ` | Dừng: Hết Thẻ Càn Quét (còn ${ticketState.get(sweepCosts.specialItemId)})`
        : ` | Thẻ còn: ${ticketState.get(sweepCosts.specialItemId)}`;

    return {
        playerState: freshPlayer,
        outOfTickets: ticketState.outOfTickets,
        remainingTickets: ticketState.get(sweepCosts.specialItemId),
        summary: `Càn quét (${parts.join(" | ")}${ticketSuffix})`
    };
}

module.exports = {
    SWEEP_ACTION_DELAY_MS,
    SECTION_DELAY_MS,
    sweepSanBat,
    sweepThiLuyen,
    sweepViThu,
    sweepTranhBa,
    runSweepTask
};
