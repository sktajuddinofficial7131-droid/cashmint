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

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json"
  };

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" })
    };
  }

  try {
    const authHeader = event.headers.authorization || "";
    const token = authHeader.replace(/^Bearer\s+/i, "");

    if (!token) {
      throw new Error("Authentication required");
    }

    const decoded = await admin.auth().verifyIdToken(token);
    const uid = decoded.uid;

    const data = JSON.parse(event.body || "{}");
    const game = data.game;
    const claimId = data.claimId;

    if (!["spin", "scratch"].includes(game)) {
      throw new Error("Invalid game");
    }

    if (
      typeof claimId !== "string" ||
      !/^[a-zA-Z0-9_-]{12,100}$/.test(claimId)
    ) {
      throw new Error("Invalid claim ID");
    }

    const reward = [1, 2, 5, 10][randomInt(4)];

    const userRef = db.collection("users").doc(uid);
    const claimRef = userRef.collection("rewardClaims").doc(claimId);

    const result = await db.runTransaction(async (tx) => {
      const oldClaim = await tx.get(claimRef);

      if (oldClaim.exists) {
        return {
          duplicate: true,
          reward: oldClaim.data().reward
        };
      }

      const userSnap = await tx.get(userRef);

      const currentBalance = Number(
        userSnap.exists
          ? userSnap.data().cashMintWalletBalance || 0
          : 0
      );

      const newBalance = currentBalance + reward;

      tx.set(
        userRef,
        {
          cashMintWalletBalance: newBalance
        },
        { merge: true }
      );

      tx.create(claimRef, {
        game,
        reward,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        duplicate: false,
        reward,
        balance: newBalance
      };
    });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        ...result
      })
    };

  } catch (error) {
    return {
      statusCode: 401,
      headers,
      body: JSON.stringify({
        success: false,
        error: error.message
      })
    };
  }
};
