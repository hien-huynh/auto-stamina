const { sleep } = require("../core/gameClient");

const SWEEP_ACTION_DELAY_MS = 1000;    // 1s giữa mỗi lần càn quét
const SECTION_DELAY_MS = 3000;         // 3s giữa các khu vực khi Càn Quét Tất Cả
const UI_CLICK_DELAY_MS = 350;         // Nhịp chuyển popup UI tự nhiên
const BOX_CLICK_DELAY_MS = 700;        // Nhịp bấm mở từng rương Tranh Bá
const DEFAULT_SWEEP_TICKET_ID = 40010; // Thẻ Càn Quét (ConfigData.json)

const SAN_BAT_GROUPS = [
    { name: "Làng Mưa", prefix: 5503, firstStageId: 55031, stages: [55039, 55038, 55037, 55036, 55035, 55034, 55033, 55032, 55031] },
    { name: "Rừng Săn Bắt", prefix: 5504, firstStageId: 55041, stages: [55049, 55048, 55047, 55046, 55045, 55044, 55043, 55042, 55041] }
];

const THI_LUYEN_GROUPS = [
    { name: "Thác Chân Thật", prefix: 5500, firstStageId: 55001, stages: [55009, 55008, 55007, 55006, 55005, 55004, 55003, 55002, 55001] },
    { name: "Điện Cóc Thần", prefix: 5501, firstStageId: 55011, stages: [55019, 55018, 55017, 55016, 55015, 55014, 55013, 55012, 55011] },
    { name: "Con Đường Nữ Ninja", prefix: 5502, firstStageId: 55021, stages: [55029, 55028, 55027, 55026, 55025, 55024, 55023, 55022, 55021] }
];

// Đúng 5 Vĩ Thú hiện có trong UI BeastMain & ConfigData.json (Nhất Vĩ -> Ngũ Vĩ)
const VI_THU_GROUPS = [
    "Nhất Vĩ", "Nhị Vĩ", "Tam Vĩ", "Tứ Vĩ", "Ngũ Vĩ"
].map((name, idx) => {
    const base = 55050 + idx * 10;
    return {
        name,
        prefix: Math.floor(base / 10),
        firstStageId: base + 1,
        stages: [7, 6, 5, 4, 3, 2, 1].map((t) => base + t)
    };
});

function getSweepCosts(configs) {
    const gv = (configs && configs.globalVarMap) || {};
    return {
        specialItemId: Number(gv.SWEEP_SPECIAL_COST_ITEM_ID) || DEFAULT_SWEEP_TICKET_ID,
        specialItemCost: Math.max(1, Number(gv.SWEEP_SPECIAL_COST_ITEM_NUM) || 10),
        ninjaItemId: Number(gv.SWEEP_NINJA_COST_ITEM_ID) || DEFAULT_SWEEP_TICKET_ID,
        ninjaItemCost: Math.max(1, Number(gv.SWEEP_NINJA_COST_ITEM_NUM) || 1)
    };
}

// Đồng bộ đồng hồ server giống hệt Game.startHeartBeat -> Time([]) & Cache.getServerTimeByZone()
async function fetchServerClock(client) {
    const localAnchorMs = Date.now();
    let baseServerSec = Math.floor(localAnchorMs / 1000);
    let offsetSec = 7 * 3600; // Mặc định UTC+7 (VN) nếu thiếu trường offset

    const tRes = await client.postRpc("Time", []);
    if (tRes.ok && tRes.data) {
        if (Number(tRes.data.time) > 0) baseServerSec = Number(tRes.data.time);
        if (tRes.data.offset !== undefined && tRes.data.offset !== null && Number(tRes.data.offset) !== 0) {
            offsetSec = Number(tRes.data.offset);
        } else {
            offsetSec = 28800; // Khớp mặc định Cache.setServerTime trong game.js (e.offset ? e.offset : 28800)
        }
    }

    return {
        offsetSec,
        nowSec() {
            const elapsedSec = Math.floor((Date.now() - localAnchorMs) / 1000);
            return baseServerSec + Math.max(0, elapsedSec);
        },
        getZoneDayAndHour() {
            const shifted = new Date((this.nowSec() + this.offsetSec) * 1000);
            let day = shifted.getUTCDay(); // 0=CN, 1=T2..6=T7
            if (day === 0) day = 7;
            const hour = shifted.getUTCHours();
            return { day, hour };
        }
    };
}

// Kiểm tra lịch mở cổng theo đúng công thức TrainMainLayer / TrialsMainLayer / BeastItemRender (mốc reset 05:00 sáng)
function isZoneOpenToday(openWeekdayStr, serverClock, hasOpenInEvent) {
    if (hasOpenInEvent) return true;
    const raw = String(openWeekdayStr || "").trim();
    if (!raw) return false;

    const { day, hour } = serverClock.getZoneDayAndHour();
    const parts = raw.split("/");
    for (let i = 0; i < parts.length; i++) {
        let openDay = parseInt(parts[i], 10);
        if (Number.isNaN(openDay)) continue;
        if (openDay + 1 === 8 && hour < 5) {
            openDay = 0;
        }
        if ((day === openDay && hour >= 5) || (day === openDay + 1 && hour < 5)) {
            return true;
        }
    }
    return false;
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

// Khớp chuỗi khởi tạo vào Làng: BagInfo -> GetSecrets([]) -> ChapterInfo([])
async function initTownMapChapters(client) {
    await client.postRpc("GetSecrets", []);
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

// Đồng bộ thanh SP sau khi MopupView nhận kết quả càn quét
async function syncSpBarAfterMopup(client, playerState, fallbackCost = 0) {
    const spRes = await client.postRpc("SpInfo", []);
    if (spRes.ok && spRes.data && spRes.data.sp !== undefined) {
        playerState.sp = Number(spRes.data.sp) || 0;
    } else if (fallbackCost > 0) {
        playerState.sp = Math.max(0, playerState.sp - fallbackCost);
    }
}

// Mô phỏng mở màn hình TrainChooseView (gửi tuần tự DailyInfo -> GetChapterPerDayCountMulti, tính lượt còn & CD)
async function loadTrainChooseViewState(client, playerState, serverClock, firstChapterCfg, prefix, diffCode) {
    const dRes = await client.postRpc("DailyInfo", []);
    if (!dRes.ok || !dRes.data) {
        return { ok: false, error: dRes.error || "Lỗi DailyInfo" };
    }

    const dailyCount = dRes.data.dailyCount || {};
    const usedCount = Number(dailyCount[`CHAPTER_DIFFICULT_${prefix}`]) || 0;
    const justTime = Number(dailyCount[`SPECIAL_CHAPTER_TIME_${prefix}`]) || 0;

    const mRes = await client.postRpc("GetChapterPerDayCountMulti", [diffCode]);
    if (!mRes.ok) {
        return { ok: false, error: mRes.error || "Lỗi GetChapterPerDayCountMulti" };
    }
    const multiple = ((mRes.data && mRes.data.multi !== undefined) ? (Number(mRes.data.multi) || 0) : 0) + 1;

    // Công thức chính xác trong TrainChooseView.init_bg (VIP >= 4 được +1 lượt cho Rừng diff=5)
    const basePerDay = Number(firstChapterCfg.per_day_count) || 0;
    const perDayWithVip = (playerState.vipLv >= 4 && diffCode === 5)
        ? (basePerDay + 1)
        : basePerDay;
    const remainTurns = Math.max(0, perDayWithVip * multiple - usedCount);

    // VIP < 11 bị giới hạn cd_time (600s = 10 phút) giữa 2 lượt; VIP >= 11 không có CD
    let remainCdSec = 0;
    if (playerState.vipLv < 11 && remainTurns > 0 && justTime > 0) {
        const cdTime = Number(firstChapterCfg.cd_time) || 0;
        const elapsed = serverClock.nowSec() - justTime;
        if (elapsed < cdTime) {
            remainCdSec = Math.ceil(cdTime - elapsed);
        }
    }

    return {
        ok: true,
        usedCount,
        multiple,
        remainTurns,
        remainCdSec
    };
}

// Mô phỏng bấm chọn ải để mở popup FightGoView (gửi tuần tự ChapterCountInfo -> GetChapterPerDayCountMulti)
async function openFightGoView(client, stageId, diffCode) {
    const cRes = await client.postRpc("ChapterCountInfo", [stageId, diffCode]);
    if (!cRes.ok) return { ok: false, error: cRes.error || "Lỗi ChapterCountInfo" };

    const mRes = await client.postRpc("GetChapterPerDayCountMulti", [diffCode]);
    if (!mRes.ok) return { ok: false, error: mRes.error || "Lỗi GetChapterPerDayCountMulti" };

    return {
        ok: true,
        todayCount: (cRes.data && Number(cRes.data.todayCount)) || 0,
        resetCount: (cRes.data && Number(cRes.data.resetCount)) || 0,
        multiple: ((mRes.data && mRes.data.multi !== undefined) ? (Number(mRes.data.multi) || 0) : 0) + 1
    };
}

async function tryBuyOneSpIfNeeded(client, configs, playerState, spCost, tag) {
    if (spCost <= 0 || playerState.sp >= spCost) return true;
    let safety = 0;
    while (playerState.sp < spCost && safety < 15) {
        safety++;
        console.log(`[${tag}] Thiếu Thể Lực (${playerState.sp}/${spCost} SP) -> Tự mua thêm ĐÚNG 1 lượt Thể Lực rồi càn quét tiếp...`);
        const buyRes = await client.buyStaminaTimes(1, (configs && configs.spBuyTiers) || [], playerState);
        if (buyRes && buyRes.playerState) {
            playerState.sp = buyRes.playerState.sp;
            playerState.stone = buyRes.playerState.stone;
            playerState.gold = buyRes.playerState.gold;
            playerState.teamLv = buyRes.playerState.teamLv;
            playerState.vipLv = buyRes.playerState.vipLv;
            playerState.rawAttr = buyRes.playerState.rawAttr;
        }
        if (!buyRes || buyRes.bought <= 0) {
            console.log(`[${tag}] Không thể mua thêm Thể Lực (hết lượt hoặc không đủ KC) -> Dừng.`);
            return false;
        }
    }
    return playerState.sp >= spCost;
}

async function sweepSpecialGroups({ client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, tag, diffCode, groups, autoBuySpOneByOne = false }) {
    const { chapterMap } = configs;
    const { specialItemId, specialItemCost } = sweepCosts;
    let totalSweeps = 0;

    if (ticketState.outOfTickets) return { totalSweeps: 0 };

    // BƯỚC 1 (Người thật): Bấm mở icon Khu Vực (TrainMainLayer / TrialsMainLayer / BeastMain)
    console.log(`\n[${tag}] Mở giao diện khu vực (diff=${diffCode}) -> Kiểm tra sự kiện & lịch mở cổng...`);
    const evRes = await client.postRpc("HasSepcialChapterOpenInEvent", [diffCode]);
    const hasOpenInEvent = Boolean(evRes.ok && evRes.data && evRes.data.hasOpenInEvent);
    await sleep(UI_CLICK_DELAY_MS);

    for (const grp of groups) {
        if (ticketState.outOfTickets) break;

        const firstCh = chapterMap[grp.firstStageId];
        if (!firstCh) continue;

        // Kiểm tra cổng có mở hôm nay không (cổng xám đóng thì người thật không bấm vào được)
        if (!isZoneOpenToday(firstCh.open_weekday, serverClock, hasOpenInEvent)) {
            console.log(`[${tag}] ${grp.name}: Hôm nay cổng đóng (lịch mở: ${firstCh.open_weekday}) -> Bỏ qua.`);
            continue;
        }

        // BƯỚC 2 (Người thật): Bấm vào cổng đang mở -> Mở TrainChooseView (DailyInfo -> GetChapterPerDayCountMulti)
        let chooseState = await loadTrainChooseViewState(client, playerState, serverClock, firstCh, grp.prefix, diffCode);
        if (!chooseState.ok) {
            console.log(`[${tag}] ${grp.name}: Không tải được thông tin cổng (${chooseState.error}) -> Bỏ qua.`);
            continue;
        }

        if (chooseState.remainTurns <= 0) {
            console.log(`[${tag}] ${grp.name}: Hết lượt trong ngày (0 lượt còn lại) -> Đóng cổng.`);
            await sleep(UI_CLICK_DELAY_MS);
            continue;
        }

        if (chooseState.remainCdSec > 0) {
            console.log(`[${tag}] ${grp.name}: Còn ${chooseState.remainTurns} lượt nhưng đang hồi chiêu ${chooseState.remainCdSec}s (VIP ${playerState.vipLv} < 11) -> Đóng cổng.`);
            await sleep(UI_CLICK_DELAY_MS);
            continue;
        }

        // Tìm ngay ải cao nhất đủ cấp (teamLv >= lv_limit) & đã đạt 3 sao (star >= 3) để hiện nút Càn Quét
        const sweepableStages = grp.stages.filter((stId) => {
            const ch = chapterMap[stId];
            if (!ch) return false;
            const reqLv = Number(ch.lv_limit) || 1;
            const stars = Number(starMap[stId]) || 0;
            return playerState.teamLv >= reqLv && stars >= 3;
        });

        if (sweepableStages.length === 0) {
            console.log(`[${tag}] ${grp.name}: Chưa có ải nào đủ cấp & đạt 3 sao để hiện nút Càn Quét -> Đóng cổng.`);
            await sleep(UI_CLICK_DELAY_MS);
            continue;
        }

        const targetStageId = sweepableStages[0];
        const targetCh = chapterMap[targetStageId];
        const spCost = Number(targetCh.cost_sp) || 0;
        let zoneSweeps = 0;

        console.log(`[${tag}] Vào [${grp.name}] -> Còn ${chooseState.remainTurns} lượt -> Chọn ải 3★ cao nhất: ${targetStageId} (${targetCh.name})...`);
        await sleep(UI_CLICK_DELAY_MS);

        // Lặp thao tác người thật: Mở popup ải (FightGoView) -> Kiểm tra Thẻ & SP -> Bấm Càn Quét (MopupView) -> SpInfo + DailyInfo
        let guard = 0;
        while (chooseState.remainTurns > 0 && chooseState.remainCdSec <= 0 && guard < 20) {
            guard++;

            // BƯỚC 3 (Người thật): Bấm vào ải cao nhất -> Mở FightGoView (ChapterCountInfo -> GetChapterPerDayCountMulti)
            const fgRes = await openFightGoView(client, targetStageId, diffCode);
            if (!fgRes.ok) {
                console.log(`[${tag}] ${grp.name}: Lỗi mở bảng ải ${targetStageId} (${fgRes.error}) -> Dừng cổng.`);
                break;
            }

            // Kiểm tra điều kiện ngay trên FightGoView trước khi bấm nút Càn Quét (giống hệt client)
            if (spCost > 0 && playerState.sp < spCost) {
                if (autoBuySpOneByOne) {
                    const boughtOk = await tryBuyOneSpIfNeeded(client, configs, playerState, spCost, `${tag} ${grp.name}`);
                    if (!boughtOk) break;
                } else {
                    console.log(`[${tag}] ${grp.name} (ải ${targetStageId}): Không đủ Thể Lực (${playerState.sp}/${spCost} SP) -> Đóng bảng ải.`);
                    break;
                }
            }
            if (!ticketState.hasEnough(specialItemId, specialItemCost)) {
                ticketState.markOutOfTickets(tag, specialItemId, specialItemCost);
                break;
            }

            await sleep(UI_CLICK_DELAY_MS);

            // BƯỚC 4 (Người thật): Bấm nút Càn Quét -> Mở MopupView -> Gửi SweepSpecial([stageId, diffCode, 1])
            const sRes = await client.postRpc("SweepSpecial", [targetStageId, diffCode, 1]);
            if (!sRes.ok) {
                console.log(`[${tag}] ${grp.name} (ải ${targetStageId}): Dừng càn quét (${sRes.error || "lỗi"}).`);
                break;
            }

            zoneSweeps++;
            totalSweeps++;
            ticketState.consume(specialItemId, specialItemCost);

            // BƯỚC 5 (Tự động của Client sau MopupView): Gửi SpInfo([]) & đóng FightGoView làm mới TrainChooseView (DailyInfo -> GetChapterPerDayCountMulti)
            await syncSpBarAfterMopup(client, playerState, spCost);
            chooseState = await loadTrainChooseViewState(client, playerState, serverClock, firstCh, grp.prefix, diffCode);

            console.log(`[${tag}] Càn quét thành công ${grp.name} - ải ${targetStageId} (${targetCh.name}) | Lần #${zoneSweeps} | Lượt còn: ${chooseState.ok ? chooseState.remainTurns : "?"} | Thẻ còn: ${ticketState.get(specialItemId)} | SP: ${playerState.sp}`);

            // Delay 1s giữa mỗi lần càn quét theo yêu cầu
            await sleep(SWEEP_ACTION_DELAY_MS);

            if (!chooseState.ok) break;
            if (chooseState.remainTurns > 0 && chooseState.remainCdSec > 0) {
                console.log(`[${tag}] ${grp.name}: Vào hồi chiêu ${chooseState.remainCdSec}s sau lần quét (VIP ${playerState.vipLv} < 11) -> Dừng cổng.`);
                break;
            }
        }
    }

    console.log(`[${tag}] Hoàn tất khu vực: Tổng ${totalSweeps} lần càn quét | Thẻ còn: ${ticketState.get(specialItemId)}.`);
    return { totalSweeps };
}

async function sweepSanBat(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, options = {}) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        serverClock,
        ticketState,
        sweepCosts,
        tag: "SWEEP-SAN-BAT",
        diffCode: 5,
        groups: SAN_BAT_GROUPS,
        autoBuySpOneByOne: Boolean(options && options.autoBuySpOneByOne)
    });
}

async function sweepThiLuyen(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, options = {}) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        serverClock,
        ticketState,
        sweepCosts,
        tag: "SWEEP-THI-LUYEN",
        diffCode: 4,
        groups: THI_LUYEN_GROUPS,
        autoBuySpOneByOne: Boolean(options && options.autoBuySpOneByOne)
    });
}

async function sweepViThu(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, options = {}) {
    return sweepSpecialGroups({
        client,
        configs,
        playerState,
        starMap,
        serverClock,
        ticketState,
        sweepCosts,
        tag: "SWEEP-VI-THU",
        diffCode: 8,
        groups: VI_THU_GROUPS,
        autoBuySpOneByOne: Boolean(options && options.autoBuySpOneByOne)
    });
}

async function sweepTranhBa(client, playerState, ticketState, sweepCosts) {
    const TAG = "SWEEP-TRANH-BA";
    const { ninjaItemId, ninjaItemCost } = sweepCosts;

    if (ticketState.outOfTickets) {
        return { totalSweeps: 0, totalBoxes: 0, resetDone: false };
    }

    console.log(`\n[${TAG}] Mở giao diện Nhẫn Giới Tranh Bá (DailyGet -> NinjaFightInfo) | Thẻ hiện có: ${ticketState.get(ninjaItemId)} (tốn ${ninjaItemCost}/lần)...`);

    let totalSweeps = 0;
    let totalBoxes = 0;
    let resetDone = false;

    function parseNinjaFightData(data, remainReset) {
        const nf = data.ninjaFight || null;
        const waves = Array.isArray(data.fightWaves) ? data.fightWaves : [];
        return {
            ok: true,
            ninjaFight: nf,
            difficult: nf ? (Number(nf.difficult) || 1) : 1,
            hasPass3: Number(data.hasPass3) || 0,
            waves,
            remainReset
        };
    }

    // Đúng thứ tự tuần tự của ExpeditionMainLayer: DailyGet(["NINJA_FIGHT_RESET_COUNT"]) -> NinjaFightInfo([])
    async function enterExpeditionMain() {
        const dgRes = await client.postRpc("DailyGet", ["NINJA_FIGHT_RESET_COUNT"]);
        const resetUsed = (dgRes.ok && dgRes.data && dgRes.data.value !== undefined)
            ? (Number(dgRes.data.value) || 0)
            : 1;
        const remainReset = Math.max(0, 1 - resetUsed);

        const nfRes = await client.postRpc("NinjaFightInfo", []);
        if (!nfRes.ok || !nfRes.data) {
            return { ok: false, error: nfRes.error || "Lỗi NinjaFightInfo", remainReset };
        }

        // Lần đầu tiên tài khoản vào Tranh Bá (ninjaFight == null) -> client tự gọi toReset(1): ResetNinjaFight([1]) -> NinjaFightInfo([])
        if (nfRes.data.ninjaFight == null) {
            const rst1 = await client.postRpc("ResetNinjaFight", [1]);
            if (!rst1.ok) {
                return { ok: false, error: rst1.error || "Lỗi khởi tạo Tranh Bá lần đầu", remainReset };
            }
            const nfAfter = await client.postRpc("NinjaFightInfo", []);
            if (!nfAfter.ok || !nfAfter.data) {
                return { ok: false, error: nfAfter.error || "Lỗi NinjaFightInfo sau khởi tạo", remainReset };
            }
            return parseNinjaFightData(nfAfter.data, remainReset);
        }

        return parseNinjaFightData(nfRes.data, remainReset);
    }

    async function refreshNinjaFightInfo(remainReset) {
        const nfRes = await client.postRpc("NinjaFightInfo", []);
        if (!nfRes.ok || !nfRes.data) {
            return { ok: false, error: nfRes.error || "Lỗi NinjaFightInfo", remainReset };
        }
        return parseNinjaFightData(nfRes.data, remainReset);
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
                    console.log(`[${TAG}] [${roundLabel}] Đã bấm mở rương thưởng tầng ${waveNum}/15!`);
                } else {
                    console.log(`[${TAG}] [${roundLabel}] Lỗi mở rương tầng ${waveNum}: ${bRes.error || "lỗi"}`);
                }
                await sleep(BOX_CLICK_DELAY_MS);
            }
        }
        return opened;
    }

    async function sweepOneRound(roundLabel, initialState) {
        let st = initialState;

        for (let step = 1; step <= 20; step++) {
            if (!st || !st.ok) {
                console.log(`[${TAG}] [${roundLabel}] Không đọc được trạng thái: ${st ? st.error : "lỗi"}`);
                return { completed: false, state: st };
            }

            // 1. Mở hết các rương đã thắng nhưng chưa nhận thưởng (miễn phí, không tốn thẻ)
            const opened = await openAllPendingBoxes(st.waves, roundLabel);
            if (opened > 0) {
                st = await refreshNinjaFightInfo(st.remainReset);
                if (!st.ok) return { completed: false, state: st };
            }

            // 2. Kiểm tra đã max 15/15 ải chưa
            const isMaxWaves = st.waves.length >= 15 && st.waves.every((w) => Number(w.is_win) === 1);
            if (isMaxWaves) {
                await openAllPendingBoxes(st.waves, roundLabel);
                console.log(`[${TAG}] [${roundLabel}] Đã hoàn tất 15/15 ải & nhận hết thưởng!`);
                return { completed: true, state: st };
            }

            // 3. Kiểm tra nút Càn Quét có thực sự hiển thị trên giao diện không (chỉ hiện khi difficult == 3 && hasPass3 == 1)
            if (st.difficult !== 3 || st.hasPass3 !== 1) {
                console.log(`[${TAG}] [${roundLabel}] Giao diện không có nút Càn Quét (độ khó hiện tại=${st.difficult}, hasPass3=${st.hasPass3} - cần độ khó Khó & đã phá đảo Khó) -> Dừng để không gọi hàm tắt.`);
                return { completed: false, state: st };
            }

            // 4. Kiểm tra tuyệt đối Thẻ Càn Quét trước khi bấm Càn Quét để KHÔNG trừ Kim Cương
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                await ticketState.refreshFromBag();
                if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                    ticketState.markOutOfTickets(TAG, ninjaItemId, ninjaItemCost);
                    return { completed: false, state: st };
                }
            }

            await sleep(UI_CLICK_DELAY_MS);

            // 5. Bấm nút Càn Quét (toSweep -> MopupView(0, 0, 1, 2)): gửi SweepNinja([]) -> SpInfo([]) -> NinjaFightInfo([])
            const sRes = await client.postRpc("SweepNinja", []);
            if (!sRes.ok) {
                console.log(`[${TAG}] [${roundLabel}] SweepNinja dừng: ${sRes.error || "không thể càn quét thêm"}`);
                return { completed: false, state: st };
            }

            totalSweeps++;
            ticketState.consume(ninjaItemId, ninjaItemCost);

            // Chuỗi đồng bộ tự động của MopupView & ExpeditionMainLayer ngay sau SweepNinja
            await syncSpBarAfterMopup(client, playerState, 0);
            st = await refreshNinjaFightInfo(st.remainReset);

            console.log(`[${TAG}] [${roundLabel}] Càn quét SweepNinja thành công (lần #${totalSweeps}) | Thẻ còn: ${ticketState.get(ninjaItemId)} -> Kiểm tra & mở rương...`);
            await sleep(SWEEP_ACTION_DELAY_MS);
        }

        return { completed: false, state: st };
    }

    // BƯỚC 1: Mở giao diện Tranh Bá & xử lý Vòng 1
    const initSt = await enterExpeditionMain();
    if (!initSt.ok) {
        console.log(`[${TAG}] Không thể mở Nhẫn Giới Tranh Bá: ${initSt.error}`);
        return { totalSweeps: 0, totalBoxes: 0, resetDone: false };
    }
    await sleep(UI_CLICK_DELAY_MS);

    const round1 = await sweepOneRound("Vòng 1", initSt);

    // BƯỚC 2: Nếu đã max 15/15 ải & chưa hết thẻ -> kiểm tra lượt làm mới, mở bảng ExpeditionAgainView (GetNinjaPassData) rồi chọn Khó (3)
    if (round1.completed && !ticketState.outOfTickets) {
        const afterR1 = await enterExpeditionMain();
        if (afterR1.ok && afterR1.remainReset > 0) {
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                await ticketState.refreshFromBag();
            }
            if (!ticketState.hasEnough(ninjaItemId, ninjaItemCost)) {
                ticketState.markOutOfTickets(TAG, ninjaItemId, ninjaItemCost);
            } else {
                // Mở bảng chọn độ khó ExpeditionAgainView -> gửi GetNinjaPassData([]) như người thật
                console.log(`[${TAG}] Bấm "Bắt đầu lại" (còn ${afterR1.remainReset} lượt) -> Mở bảng chọn độ khó (GetNinjaPassData)...`);
                const passRes = await client.postRpc("GetNinjaPassData", []);
                const passData = (passRes.ok && passRes.data) ? passRes.data : null;
                const unlockedHard = !passData || (Number(passData[1]) !== 0 && Number(passData[2]) !== 0);

                if (!unlockedHard) {
                    console.log(`[${TAG}] Tài khoản chưa mở khóa độ khó Khó trong GetNinjaPassData -> Bỏ qua làm mới.`);
                } else {
                    await sleep(UI_CLICK_DELAY_MS);
                    console.log(`[${TAG}] Chọn độ khó: Khó (3) -> ResetNinjaFight([3]) -> NinjaFightInfo([])...`);
                    const rstRes = await client.postRpc("ResetNinjaFight", [3]);
                    if (rstRes.ok) {
                        resetDone = true;
                        const round2Init = await refreshNinjaFightInfo(Math.max(0, afterR1.remainReset - 1));
                        await sleep(SWEEP_ACTION_DELAY_MS);
                        await sweepOneRound("Vòng 2 (Khó)", round2Init);
                    } else {
                        console.log(`[${TAG}] Không thể làm mới Tranh Bá ở độ khó Khó (3): ${rstRes.error || "lỗi"}`);
                    }
                }
            }
        } else {
            console.log(`[${TAG}] Đã hết lượt làm mới Tranh Bá trong ngày (remainReset=${afterR1.ok ? afterR1.remainReset : 0}).`);
        }
    }

    console.log(`[${TAG}] Tổng kết: ${totalSweeps} lần SweepNinja | Mở ${totalBoxes} rương${resetDone ? " | Đã làm mới độ khó Khó" : ""} | Thẻ còn: ${ticketState.get(ninjaItemId)}.`);
    return { totalSweeps, totalBoxes, resetDone };
}

async function runSweepTask(client, configs, playerState, mode, ownedItems = null, selectedKeys = null, options = {}) {
    const customSet = Object.create(null);
    if (Array.isArray(selectedKeys)) {
        for (const k of selectedKeys) {
            if (k) customSet[String(k).trim().toLowerCase()] = true;
        }
    }
    const wantSanBat = mode === "sweep_all" || mode === "sweep_san_bat" || (mode === "sweep_custom" && Boolean(customSet.san_bat));
    const wantThiLuyen = mode === "sweep_all" || mode === "sweep_thi_luyen" || (mode === "sweep_custom" && Boolean(customSet.thi_luyen));
    const wantViThu = mode === "sweep_all" || mode === "sweep_vi_thu" || (mode === "sweep_custom" && Boolean(customSet.vi_thu));
    const wantTranhBa = mode === "sweep_all" || mode === "sweep_tranh_ba" || (mode === "sweep_custom" && Boolean(customSet.tranh_ba));
    const sweepOpts = { autoBuySpOneByOne: Boolean(options && options.autoBuySpOneByOne) };

    const sweepCosts = getSweepCosts(configs);
    const serverClock = await fetchServerClock(client);
    const ticketState = await createTicketTracker(client, ownedItems);
    const needSpecial = wantSanBat || wantThiLuyen || wantViThu;
    const starMap = needSpecial ? await initTownMapChapters(client) : Object.create(null);

    const { day, hour } = serverClock.getZoneDayAndHour();
    console.log(`[SWEEP] Khởi chạy mode=${mode} | Giờ Server: Thứ ${day === 7 ? "CN" : (day + 1)} (${hour}h) | Thẻ Càn Quét (ID ${sweepCosts.specialItemId}): ${ticketState.get(sweepCosts.specialItemId)} | Mua SP 1-lần-1: ${sweepOpts.autoBuySpOneByOne ? "BẬT" : "TẮT"} | Không dùng KC mua thẻ.`);

    const tasks = [];
    if (wantSanBat) {
        tasks.push({
            name: "Rừng Săn Bắt",
            run: async () => {
                const r = await sweepSanBat(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, sweepOpts);
                return `Rừng: ${r.totalSweeps}`;
            }
        });
    }
    if (wantThiLuyen) {
        tasks.push({
            name: "Thí Luyện",
            run: async () => {
                const r = await sweepThiLuyen(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, sweepOpts);
                return `Thí luyện: ${r.totalSweeps}`;
            }
        });
    }
    if (wantViThu) {
        tasks.push({
            name: "Vĩ Thú",
            run: async () => {
                const r = await sweepViThu(client, configs, playerState, starMap, serverClock, ticketState, sweepCosts, sweepOpts);
                return `Vĩ thú: ${r.totalSweeps}`;
            }
        });
    }
    if (wantTranhBa) {
        tasks.push({
            name: "Tranh Bá",
            run: async () => {
                const r = await sweepTranhBa(client, playerState, ticketState, sweepCosts);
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
        if (i > 0) {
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

// 22:00 Chốt sổ Nhiệm Vụ Hàng Ngày: chỉ quét bù ải Thường (#3, diff=1), Tinh Anh (#4, diff=2), Anh Hùng (#5, diff=3) nếu còn thiếu
// CHỈ chọn chương đã mở 3 sao có ID cao nhất (chương mở cuối cùng) -> tuyệt đối không đụng ải chưa mở!
async function sweepStoryChaptersForDailyMissions(client, configs, playerState, ownedItems = null, options = {}) {
    const TAG = "STORY-CATCHUP";
    const autoBuySpOneByOne = Boolean(options && options.autoBuySpOneByOne);
    const gv = (configs && configs.globalVarMap) || {};
    const chapterMap = (configs && configs.chapterMap) || {};
    const taskDefs = Array.isArray(configs && configs.dailyTaskList) ? configs.dailyTaskList : [];
    const teamLv = Number(playerState && playerState.teamLv) || 0;

    const getTaskTarget = (taskType, fallback) => {
        const found = taskDefs.find((t) => t && Number(t.task_type) === taskType);
        return (found && Number(found.amount) > 0) ? Number(found.amount) : fallback;
    };

    const specs = [
        { taskType: 3, diffCode: 1, label: "Ải Thường", target: getTaskTarget(3, 7), minLv: 1 },
        { taskType: 4, diffCode: 2, label: "Ải Tinh Anh", target: getTaskTarget(4, 3), minLv: Number(gv.DIFF_2_OPEN_LV) || 5 },
        { taskType: 5, diffCode: 3, label: "Ải Anh Hùng", target: getTaskTarget(5, 1), minLv: Number(gv.DIFF_3_OPEN_LV) || 10 }
    ];

    const dRes = await client.postRpc("DailyInfo", []);
    const dc = (dRes.ok && dRes.data && dRes.data.dailyCount) || {};

    const missingSpecs = [];
    for (const sp of specs) {
        if (teamLv > 0 && teamLv < sp.minLv) continue;
        const received = Number(dc[`PLAYER_COMPLETE_DAILT_TASK_${sp.taskType}`]) > 0;
        const progress = Number(dc[`PLAYER_DIALY_TASK_${sp.taskType}`]) || 0;
        if (!received && progress < sp.target) {
            missingSpecs.push({ ...sp, progress, missing: sp.target - progress });
        }
    }

    if (missingSpecs.length === 0) {
        console.log(`[${TAG}] Tất cả nhiệm vụ Ải Thường (#3) / Tinh Anh (#4) / Anh Hùng (#5) đều đã đủ -> Bỏ qua.`);
        return { totalSweeps: 0, details: [], playerState, outOfTickets: false, note: "" };
    }

    const cRes = await client.postRpc("ChapterInfo", []);
    if (!cRes.ok || !cRes.data || !cRes.data.chapters) {
        console.log(`[${TAG}] Lỗi ChapterInfo: ${cRes.error || "không có dữ liệu"}`);
        return { totalSweeps: 0, details: [], playerState, outOfTickets: false, note: "" };
    }

    const ticketState = await createTicketTracker(client, ownedItems);
    const ticketId = DEFAULT_SWEEP_TICKET_ID;
    let totalSweeps = 0;
    const details = [];

    for (const sp of missingSpecs) {
        if (ticketState.outOfTickets) break;
        const rawList = cRes.data.chapters[String(sp.diffCode)];
        const opened3Star = (Array.isArray(rawList) ? rawList : [])
            .filter((row) => {
                if (!row) return false;
                const cid = Number(row.chapter_id) || 0;
                const star = Number(row.star) || 0;
                const cfg = chapterMap[cid];
                return cid > 50001 && star >= 3 && Boolean(cfg);
            })
            .sort((a, b) => Number(b.chapter_id) - Number(a.chapter_id)); // Chương đã mở cuối cùng lên đầu!

        if (opened3Star.length === 0) {
            console.log(`[${TAG}] ${sp.label}: Chưa có ải 3★ đã mở để càn quét -> Bỏ qua.`);
            continue;
        }

        let remaining = sp.missing;
        let sweptForSpec = 0;
        console.log(`[${TAG}] ${sp.label} đang thiếu ${remaining}/${sp.target} lượt -> Chọn từ chương 3★ mở cuối cùng (${opened3Star[0].chapter_id})...`);

        for (const row of opened3Star) {
            if (remaining <= 0 || ticketState.outOfTickets) break;
            const stageId = Number(row.chapter_id);
            const ch = chapterMap[stageId];
            const spCost = Number(ch.cost_sp) || (sp.diffCode === 1 ? 6 : (sp.diffCode === 2 ? 10 : 14));

            const fgRes = await openFightGoView(client, stageId, sp.diffCode);
            if (!fgRes.ok) continue;

            const basePerDay = Number(ch.per_day_count) || 50;
            const maxTurns = basePerDay * fgRes.multiple;
            const remainStageTurns = Math.max(0, maxTurns - fgRes.todayCount);
            if (remainStageTurns <= 0) continue;

            let stageLeft = Math.min(remaining, remainStageTurns);
            while (stageLeft > 0) {
                if (!ticketState.hasEnough(ticketId, 1)) {
                    ticketState.markOutOfTickets(TAG, ticketId, 1);
                    break;
                }
                if (spCost > 0 && playerState.sp < spCost) {
                    if (autoBuySpOneByOne) {
                        const boughtOk = await tryBuyOneSpIfNeeded(client, configs, playerState, spCost, `${TAG} ${sp.label}`);
                        if (!boughtOk) break;
                    } else {
                        console.log(`[${TAG}] ${sp.label} (${stageId}): Thiếu SP (${playerState.sp}/${spCost}) -> Dừng.`);
                        break;
                    }
                }

                const affordableTickets = ticketState.get(ticketId);
                const affordableSp = spCost > 0 ? Math.floor(playerState.sp / spCost) : stageLeft;
                const batch = Math.min(stageLeft, affordableTickets, affordableSp);
                if (batch <= 0) break;

                const sRes = await client.postRpc("Sweep", [stageId, sp.diffCode, batch]);
                if (!sRes.ok) {
                    console.log(`[${TAG}] Lỗi Sweep([${stageId}, ${sp.diffCode}, ${batch}]): ${sRes.error || "lỗi"}`);
                    break;
                }

                ticketState.consume(ticketId, batch);
                await syncSpBarAfterMopup(client, playerState, batch * spCost);
                remaining -= batch;
                stageLeft -= batch;
                sweptForSpec += batch;
                totalSweeps += batch;

                console.log(`[${TAG}] Càn quét bù ${sp.label} - ải ${stageId} (${ch.name}) ×${batch} | Còn thiếu: ${remaining} | SP: ${playerState.sp} | Thẻ: ${ticketState.get(ticketId)}`);
                await sleep(SWEEP_ACTION_DELAY_MS);
            }
        }

        if (sweptForSpec > 0) {
            details.push(`${sp.label} +${sweptForSpec}`);
        }
    }

    const freshPlayer = totalSweeps > 0 ? await client.fetchPlayerState() : playerState;
    return {
        totalSweeps,
        details,
        playerState: freshPlayer,
        outOfTickets: ticketState.outOfTickets,
        note: details.length > 0 ? `Quét bù ải (${details.join(", ")})` : ""
    };
}

async function fetchDailyActivitiesStats(client, configs, playerState) {
    const chapterMap = (configs && configs.chapterMap) || {};
    const taskMap = (configs && configs.taskMap) || {};
    const gv = (configs && configs.globalVarMap) || {};
    const maxGoldRefresh = Number(gv.TASK_GOLD_REFRESH_PER_DAY_COUNT) || 20;

    try {
        const [
            serverClock,
            dailyRes,
            ev5, ev4, ev8,
            m5, m4, m8,
            dgReset,
            nfRes,
            taskRes
        ] = await Promise.all([
            fetchServerClock(client),
            client.postRpc("DailyInfo", []),
            client.postRpc("HasSepcialChapterOpenInEvent", [5]),
            client.postRpc("HasSepcialChapterOpenInEvent", [4]),
            client.postRpc("HasSepcialChapterOpenInEvent", [8]),
            client.postRpc("GetChapterPerDayCountMulti", [5]),
            client.postRpc("GetChapterPerDayCountMulti", [4]),
            client.postRpc("GetChapterPerDayCountMulti", [8]),
            client.postRpc("DailyGet", ["NINJA_FIGHT_RESET_COUNT"]),
            client.postRpc("NinjaFightInfo", []),
            client.postRpc("TaskInfo", [])
        ]);

        const dailyCount = (dailyRes.ok && dailyRes.data && dailyRes.data.dailyCount) || {};
        const calcZone = (groups, diffCode, evRes, mRes) => {
            const hasEvent = Boolean(evRes && evRes.ok && evRes.data && evRes.data.hasOpenInEvent);
            const mult = ((mRes && mRes.ok && mRes.data && mRes.data.multi !== undefined) ? (Number(mRes.data.multi) || 0) : 0) + 1;
            let used = 0;
            let total = 0;
            for (const grp of groups) {
                const firstCfg = chapterMap[grp.firstStageId];
                if (!firstCfg) continue;
                if (!isZoneOpenToday(firstCfg.open_weekday, serverClock, hasEvent)) continue;
                const basePerDay = Number(firstCfg.per_day_count) || 0;
                const perDay = (playerState.vipLv >= 4 && diffCode === 5) ? (basePerDay + 1) : basePerDay;
                const maxTurns = perDay * mult;
                const usedTurns = Math.min(maxTurns, Number(dailyCount[`CHAPTER_DIFFICULT_${grp.prefix}`]) || 0);
                used += usedTurns;
                total += maxTurns;
            }
            return { used, total };
        };

        const san_bat = calcZone(SAN_BAT_GROUPS, 5, ev5, m5);
        const thi_luyen = calcZone(THI_LUYEN_GROUPS, 4, ev4, m4);
        const vi_thu = calcZone(VI_THU_GROUPS, 8, ev8, m8);

        const resetUsed = (dgReset.ok && dgReset.data && dgReset.data.value !== undefined)
            ? (Number(dgReset.data.value) || 0)
            : 0;
        const remainReset = Math.max(0, 1 - resetUsed);
        const waves = (nfRes.ok && nfRes.data && Array.isArray(nfRes.data.fightWaves)) ? nfRes.data.fightWaves : [];
        const wavesDone = waves.filter((w) => w && Number(w.is_win) === 1).length;
        const tranh_ba = { wavesDone, totalWaves: 15, remainReset };

        const tData = (taskRes.ok && taskRes.data) || {};
        const tId = Number(tData.task_id) || 0;
        const tCfg = taskMap[tId] || null;
        const ninja_mission = {
            todayCount: Number(tData.today_count) || 0,
            totalCount: Number(tData.total_count) || 25,
            goldRefreshCount: Number(tData.gold_refresh_count) || 0,
            maxGoldRefresh,
            taskLv: Number(tCfg && tCfg.lv) || 0,
            taskName: (tCfg && tCfg.name) || ""
        };

        return {
            san_bat,
            thi_luyen,
            vi_thu,
            tranh_ba,
            ninja_mission,
            updated_at: new Date().toISOString()
        };
    } catch (err) {
        console.log(`[ACTIVITY-STATS] Không lấy được số lượt hoạt động ngày: ${err.message}`);
        return null;
    }
}

module.exports = {
    SWEEP_ACTION_DELAY_MS,
    SECTION_DELAY_MS,
    sweepSanBat,
    sweepThiLuyen,
    sweepViThu,
    sweepTranhBa,
    runSweepTask,
    sweepStoryChaptersForDailyMissions,
    fetchDailyActivitiesStats
};
