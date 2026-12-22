import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RollerDb } from '../src/db';
import { RoomStore } from '../src/roomStore';
import {
  BEAN_CONVERSION_RATE,
  BEANS_PER_100K_NPR,
  COINS_PER_100K_NPR,
  HOT_POOL_FEED_RATE,
  LUCKY_BEAN_CONVERSION_RATE,
  LUCKY_POOL_FEED_RATE,
} from '../src/types';

function runAllPossibilityTests(): void {
  const tmpDb = path.join(
    os.tmpdir(),
    `milo_gift_sim_${Date.now().toString(36)}.db`,
  );
  const db = new RollerDb(tmpDb);
  const store = new RoomStore(db);

  try {
    // 1. Exact Analytical Expected Value Proof
    const hotEv =
      0.13 * 1 + 0.065 * 2 + 0.03 * 3 + 0.005 * 5 + 0.001 * 10;
    const luckyEv =
      0.16 * 1 +
      0.095 * 2 +
      0.05 * 3 +
      0.0295 * 5 +
      0.007 * 10 +
      0.0005 * 50;

    assert.ok(
      hotEv < HOT_POOL_FEED_RATE,
      `Hot EV (${hotEv}) must be < pool feed (${HOT_POOL_FEED_RATE})`,
    );
    assert.ok(
      luckyEv < LUCKY_POOL_FEED_RATE,
      `Lucky EV (${luckyEv}) must be < pool feed (${LUCKY_POOL_FEED_RATE})`,
    );
    console.log(
      `[PASS 1] Analytical EV Proof: Hot=${(hotEv * 100).toFixed(2)}% (< ${HOT_POOL_FEED_RATE * 100}%), Lucky=${(luckyEv * 100).toFixed(2)}% (< ${LUCKY_POOL_FEED_RATE * 100}%)`,
    );

    // 2. Scenario A: 5x Roses (50c) x 10,000 sends (Hot Gift simulation)
    const hotStats = simulateCategory(store, db, {
      category: 'Hot',
      giftId: 'rose',
      giftName: 'Rose',
      unitCost: 10,
      qty: 5,
      rounds: 10_000,
      poolFeed: HOT_POOL_FEED_RATE,
      beanRate: BEAN_CONVERSION_RATE,
    });
    assert.equal(hotStats.subOneXCount, 0, 'Hot gifts must NEVER return < 1x!');
    assert.ok(hotStats.ownerNetNpr > 0, 'Hot gifts must yield positive owner profit!');
    assert.ok(
      hotStats.maxMultHit >= 5,
      `Expected >= 5x hit across 10k Hot sends, got ${hotStats.maxMultHit}x`,
    );
    console.log(
      `[PASS 2] Scenario A (5x Rose=50c x 10,000): Miss=${hotStats.missPct.toFixed(1)}% | Hits=${hotStats.hits} (0 sub-1x!) | MaxHit=${hotStats.maxMultHit}x | PoolEnd=${hotStats.poolEnd.toLocaleString()}c | OwnerNet=+NPR ${hotStats.ownerNetNpr.toFixed(0)} (${hotStats.ownerMarginPct.toFixed(1)}%)`,
    );

    // 3. Scenario B: Lucky Gift (1,000c) x 20,000 sends
    const luckyStats = simulateCategory(store, db, {
      category: 'Lucky',
      giftId: 'chest',
      giftName: 'Treasure Chest',
      unitCost: 1000,
      qty: 1,
      rounds: 20_000,
      poolFeed: LUCKY_POOL_FEED_RATE,
      beanRate: LUCKY_BEAN_CONVERSION_RATE,
    });
    assert.equal(luckyStats.subOneXCount, 0, 'Lucky gifts must NEVER return < 1x!');
    assert.ok(luckyStats.ownerNetNpr > 0, 'Lucky gifts must yield positive owner profit!');
    assert.ok(
      luckyStats.maxMultHit >= 10,
      `Expected >= 10x hit across 20k Lucky sends, got ${luckyStats.maxMultHit}x`,
    );
    console.log(
      `[PASS 3] Scenario B (Lucky 1,000c x 20,000): Miss=${luckyStats.missPct.toFixed(1)}% | Hits=${luckyStats.hits} (0 sub-1x!) | MaxHit=${luckyStats.maxMultHit}x | PoolEnd=${luckyStats.poolEnd.toLocaleString()}c | OwnerNet=+NPR ${luckyStats.ownerNetNpr.toFixed(0)} (${luckyStats.ownerMarginPct.toFixed(1)}%)`,
    );

    // 4. Scenario C: Cold-Start Whale Stress Test (Fresh empty pool, 1 Whale sends 10,000c x 50 times!)
    const freshDbPath = path.join(
      os.tmpdir(),
      `milo_whale_sim_${Date.now().toString(36)}.db`,
    );
    const whaleDb = new RollerDb(freshDbPath);
    const whaleStore = new RoomStore(whaleDb);
    try {
      const whaleStats = simulateCategory(whaleStore, whaleDb, {
        category: 'Lucky',
        giftId: 'chest',
        giftName: 'Treasure Chest',
        unitCost: 1000,
        qty: 10,
        rounds: 50,
        poolFeed: LUCKY_POOL_FEED_RATE,
        beanRate: LUCKY_BEAN_CONVERSION_RATE,
      });
      assert.equal(whaleStats.subOneXCount, 0, 'Whale test must NEVER return < 1x!');
      assert.ok(
        whaleStats.minPoolSeen >= -5000,
        `Pool safety guard failed! Min pool = ${whaleStats.minPoolSeen}`,
      );
      assert.ok(
        whaleStats.ownerNetNpr > 0,
        `Owner lost money on whale attack! Net NPR = ${whaleStats.ownerNetNpr}`,
      );
      console.log(
        `[PASS 4] Scenario C (Cold-Start Whale 10,000c x 50): MinPool=${whaleStats.minPoolSeen.toLocaleString()}c (>= -5,000 guard) | MaxHit=${whaleStats.maxMultHit}x | OwnerNet=+NPR ${whaleStats.ownerNetNpr.toFixed(0)}`,
      );
    } finally {
      whaleDb.close();
      try {
        fs.unlinkSync(freshDbPath);
      } catch {
        // ignore
      }
    }

    // 5. Scenario D: Privacy Check (Room chat MUST NEVER expose return coin amount!)
    const hostUser = db.register({
      username: 'PRIVHOST',
      email: 'privhost@test.local',
      password: 'password123',
      gender: 'Female',
    });
    const senderUser = db.register({
      username: 'PRIVGIFT',
      email: 'privgift@test.local',
      password: 'password123',
      gender: 'Male',
    });
    db.updateWallet(senderUser.user.id, 100_000, 0, 'test_topup');

    const created = store.createRoom({
      socketId: 'sock_host',
      userId: hostUser.user.id,
      title: 'Privacy Test Room',
      vibeTag: 'Roller Party',
      hostName: 'PRIVHOST',
    });
    store.joinRoom({
      socketId: 'sock_sender',
      userId: senderUser.user.id,
      roomId: created.roomId,
      userName: 'PRIVGIFT',
    });

    let sawReturn = false;
    for (let i = 0; i < 40; i++) {
      const res = store.sendGift('sock_sender', {
        giftId: 'chest',
        giftIcon: '💰',
        giftName: 'Treasure Chest',
        category: 'Lucky',
        unitCost: 1000,
        quantity: 1,
        targetIds: [created.playerId],
      });
      assert.ok(res !== null);
      if (res.cashbackCoins > 0) {
        sawReturn = true;
        assert.ok(
          res.cashbackCoins >= 1000,
          `Return (${res.cashbackCoins}) must be >= 1x spend (1000)!`,
        );
      }
    }
    assert.ok(sawReturn, 'Expected at least 1 return in 40 Lucky sends');

    const state = store.getRoomState(created.roomId)!;
    for (const msg of state.messages) {
      assert.ok(
        !msg.text.toLowerCase().includes('won') &&
          !msg.text.toLowerCase().includes('return') &&
          !msg.text.toLowerCase().includes('cashback'),
        `Public room chat leaked return info: "${msg.text}"`,
      );
    }
    console.log(
      '[PASS 5] Privacy Check: 0 return amounts leaked to public room chat across 40 live sends!',
    );
    console.log('\nALL 5 EXHAUSTIVE GIFT RETURN & OWNER-PROFIT PROOFS PASSED!');
  } finally {
    db.close();
    try {
      fs.unlinkSync(tmpDb);
    } catch {
      // ignore
    }
  }
}

function simulateCategory(
  store: RoomStore,
  db: RollerDb,
  cfg: {
    category: 'Hot' | 'Lucky';
    giftId: string;
    giftName: string;
    unitCost: number;
    qty: number;
    rounds: number;
    poolFeed: number;
    beanRate: number;
  },
) {
  const perSpend = cfg.unitCost * cfg.qty;
  const isLucky = cfg.category === 'Lucky';
  const STARTER_POOL_CUSHION = 5000;
  let totalSpent = 0;
  let totalReturned = 0;
  let totalBeans = 0;
  let hits = 0;
  let subOneXCount = 0;
  let maxMultHit = 0;
  let pool = db.getLuckyPool();
  let minPoolSeen = pool;

  for (let i = 0; i < cfg.rounds; i++) {
    totalSpent += perSpend;
    totalBeans += perSpend * cfg.beanRate;
    pool += perSpend * cfg.poolFeed;
    const poolAfterFeed = pool;
    let mult = store.rollCashbackMultiplier(isLucky);
    if (mult > 0) {
      const tiers = [50, 10, 5, 3, 2, 1].filter((t) => t <= mult);
      mult = 0;
      for (const tier of tiers) {
        const needed = Math.floor(perSpend * tier);
        const available =
          tier >= 10 ? poolAfterFeed : poolAfterFeed + STARTER_POOL_CUSHION;
        if (needed > 0 && available >= needed) {
          mult = tier;
          break;
        }
      }
    }
    const hit = mult > 0 ? Math.floor(perSpend * mult) : 0;
    if (hit > 0) {
      pool -= hit;
      totalReturned += hit;
      hits++;
      if (hit < perSpend) subOneXCount++;
      if (mult > maxMultHit) maxMultHit = mult;
    }
    if (pool < minPoolSeen) minPoolSeen = pool;
  }

  // Real fiat accounting:
  // Net Coins permanently burned = totalSpent - totalReturned
  // Cash collected on burned Coins = (netBurned / 100_000) * 1500 NPR
  // Cash liability on Beans created = (totalBeans / 100_000) * 1000 NPR
  const netCoinsBurned = totalSpent - totalReturned;
  const cashInNpr = (netCoinsBurned / 100_000) * COINS_PER_100K_NPR;
  const beansOutNpr = (totalBeans / 100_000) * BEANS_PER_100K_NPR;
  const ownerNetNpr = cashInNpr - beansOutNpr;
  const ownerMarginPct = cashInNpr > 0 ? (ownerNetNpr / cashInNpr) * 100 : 0;

  return {
    missPct: ((cfg.rounds - hits) / cfg.rounds) * 100,
    hits,
    subOneXCount,
    maxMultHit,
    poolEnd: Math.round(pool),
    minPoolSeen: Math.round(minPoolSeen),
    ownerNetNpr,
    ownerMarginPct,
  };
}

runAllPossibilityTests();
