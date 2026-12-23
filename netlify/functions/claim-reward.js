const admin = require("firebase-admin");
const { randomInt } = require("crypto");

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const db = admin.firestore();

function getIndiaDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};

  parts.forEach(part => {
    values[part.type] = part.value;
  });

  return `${values.year}-${values.month}-${values.day}`;
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json"
  };

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({
        success: false,
        error: "Method not allowed"
      })
    };
  }

  try {
    const authHeader =
      event.headers.authorization ||
      event.headers.Authorization ||
      "";

    const token = authHeader.replace(/^Bearer\s+/i, "");

    if (!token) {
      return {
        statusCode: 401,
        headers,
        body: JSON.stringify({
          success: false,
          error: "Authentication required"
        })
      };
    }

    const decoded = await admin.auth().verifyIdToken(token);
    const uid = decoded.uid;

    let data;

    try {
      data = JSON.parse(event.body || "{}");
    } catch {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          success: false,
          error: "Invalid request body"
        })
      };
    }

    const game = data.game;
    const claimId = data.claimId;

    if (!["spin", "scratch"].includes(game)) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          success: false,
          error: "Invalid game"
        })
      };
    }

    if (
      typeof claimId !== "string" ||
      !/^[a-zA-Z0-9_-]{12,100}$/.test(claimId)
    ) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          success: false,
          error: "Invalid claim ID"
        })
      };
    }

    const today = getIndiaDate();
    const dailyLimit = 1000;

    const userRef = db.collection("users").doc(uid);

    const claimRef = userRef
      .collection("rewardClaims")
      .doc(claimId);

    const transactionRef = userRef
      .collection("transactions")
      .doc(claimId);

    const result = await db.runTransaction(async (tx) => {

      const oldClaim = await tx.get(claimRef);
      const userSnap = await tx.get(userRef);

      if (!userSnap.exists) {
        throw new Error("User profile not found");
      }

      const userData = userSnap.data();

      const currentBalance = Number(
        userData.cashMintWalletBalance || 0
      );

      // Duplicate claim protection
      if (oldClaim.exists) {
        return {
          duplicate: true,
          reward: oldClaim.data().reward,
          balance: oldClaim.data().balanceAfter
        };
      }

      // Daily earning calculation
      const earnedToday =
        userData.cashMintDailyEarnedDate === today
          ? Number(userData.cashMintDailyEarnedCoins || 0)
          : 0;

      const remaining = dailyLimit - earnedToday;

      if (remaining <= 0) {
        return {
          limitReached: true,
          earnedToday
        };
      }

      // Server-generated reward
      const possibleRewards = [1, 2, 5, 10].filter(
        value => value <= remaining
      );

      const reward =
        possibleRewards[randomInt(possibleRewards.length)];

      const newBalance = currentBalance + reward;
      const newDailyEarned = earnedToday + reward;

      // Update wallet and daily earning
      tx.set(userRef, {
        cashMintWalletBalance: newBalance,
        cashMintDailyEarnedDate: today,
        cashMintDailyEarnedCoins: newDailyEarned
      }, { merge: true });

      // Save reward claim
      tx.create(claimRef, {
        game,
        reward,
        date: today,
        balanceAfter: newBalance,
        createdAt:
          admin.firestore.FieldValue.serverTimestamp()
      });

      // Save transaction history
      tx.create(transactionRef, {
        type: "reward",
        game,
        coins: reward,
        balanceAfter: newBalance,
        description: `${game} reward`,
        createdAt:
          admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        duplicate: false,
        reward,
        balance: newBalance,
        earnedToday: newDailyEarned,
        remaining: dailyLimit - newDailyEarned
      };
    });

    if (result.limitReached) {
      return {
        statusCode: 429,
        headers,
        body: JSON.stringify({
          success: false,
          error: "Daily earning limit reached",
          dailyLimit,
          earnedToday: result.earnedToday
        })
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        ...result
      })
    };

  } catch (error) {
    console.error("Claim reward error:", error);

    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        success: false,
        error: "Reward processing failed"
      })
    };
  }
};
