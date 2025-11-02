import TelegramBot from "node-telegram-bot-api";
import axios from "axios";
import dotenv from "dotenv";
import fs from "fs-extra";
import cron from "node-cron";

dotenv.config();

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("❌ TELEGRAM_BOT_TOKEN missing in .env");
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });
const subscribersFile = "./subscribers.json";

// Load or create subscriber file
let subscribers = [];
if (fs.existsSync(subscribersFile)) {
  subscribers = JSON.parse(fs.readFileSync(subscribersFile, "utf8"));
} else {
  fs.writeFileSync(subscribersFile, JSON.stringify([]));
}

console.log(`[${new Date().toISOString()}] ✅ Telegram bot started with polling.`);

// Handle /start command
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  const name = msg.chat.username || msg.chat.first_name || "Trader";

  if (!subscribers.includes(chatId)) {
    subscribers.push(chatId);
    fs.writeFileSync(subscribersFile, JSON.stringify(subscribers, null, 2));
    bot.sendMessage(
      chatId,
      `👋 Hello ${name}! You’re now subscribed to Polymarket Whale Alerts.\n\nYou’ll receive updates when large trades happen 🐋`
    );
    console.log(`[${new Date().toISOString()}] ➕ New subscriber: ${chatId}`);
  } else {
    bot.sendMessage(chatId, `✅ You’re already subscribed to Whale Alerts.`);
  }
});

// Handle /stop command
bot.onText(/\/stop/, (msg) => {
  const chatId = msg.chat.id;
  if (subscribers.includes(chatId)) {
    subscribers = subscribers.filter((id) => id !== chatId);
    fs.writeFileSync(subscribersFile, JSON.stringify(subscribers, null, 2));
    bot.sendMessage(chatId, `❌ You have unsubscribed from Whale Alerts.`);
    console.log(`[${new Date().toISOString()}] ➖ Unsubscribed: ${chatId}`);
  } else {
    bot.sendMessage(chatId, `ℹ️ You’re not currently subscribed.`);
  }
});

// Bot settings from env (with fallback defaults)
const POLL_INTERVAL_MINUTES = parseInt(process.env.POLL_INTERVAL_MINUTES || "1", 10);
const MIN_WHALE_USD = parseFloat(process.env.MIN_WHALE_USD || "10000");
const LOG_TO_FILE = (process.env.LOG_TO_FILE === "true");

// --- Whale checking logic ---
let lastSeenTimestamp = null;

async function checkPolymarketWhales() {
  console.log(`[${new Date().toISOString()}] 🔍 Checking Polymarket for whale trades...`);
  try {
    const res = await axios.get("https://data-api.polymarket.com/trades", {
      params: {
        limit: 50,
        // you can also use offset, or filterType/takerOnly etc if desired
      },
    });

    const trades = Array.isArray(res.data) ? res.data : (res.data.data || []);
    if (!trades.length) {
      console.log(`[${new Date().toISOString()}] No trades fetched.`);
      return;
    }

    // On first run: establish baseline timestamp and skip alerts
    if (!lastSeenTimestamp) {
      lastSeenTimestamp = trades[0].timestamp;
      console.log(`[${new Date().toISOString()}] Initial timestamp set: ${lastSeenTimestamp}`);
      return;
    }

    // find new trades (those with timestamp greater than lastSeenTimestamp)
    const newTrades = trades.filter((t) => t.timestamp > lastSeenTimestamp);
    if (newTrades.length === 0) {
      console.log(`[${new Date().toISOString()}] No new trades.`);
      return;
    }

    console.log(`[${new Date().toISOString()}] 🐋 Found ${newTrades.length} new trades.`);

    // Update lastSeenTimestamp to the most recent trade timestamp
    lastSeenTimestamp = newTrades[0].timestamp;

    // Filter for "whale" trades: we need USD value. The API gives `size` (units) and `price`.
    // So USD value = size * price
    const whaleTrades = newTrades.filter((t) => {
      if (typeof t.size === "number" && typeof t.price === "number") {
        const usdValue = t.size * t.price;
        return usdValue >= MIN_WHALE_USD;
      }
      return false;
    });

    if (whaleTrades.length === 0) {
      console.log(`[${new Date().toISOString()}] No whale trades above $${MIN_WHALE_USD}.`);
      return;
    }

    for (const trade of whaleTrades) {
      const marketTitle = trade.title || trade.slug || "Unknown market";
      const usdValue = (trade.size * trade.price).toFixed(2);
      const side = trade.side || trade.outcome || "UNKNOWN";
      const price = trade.price.toFixed(4);
      const time = new Date(trade.timestamp * 1000).toLocaleString(); // timestamp is seconds

      const message =
        `🐋 <b>Whale Trade Detected!</b>\n\n` +
        `<b>Market:</b> ${marketTitle}\n` +
        `<b>Amount (USD):</b> $${usdValue}\n` +
        `<b>Side:</b> ${side}\n` +
        `<b>Price:</b> ${price}\n` +
        `<b>Time:</b> ${time}\n\n` +
        `<i>Polymarket Whale Alerts</i>`;

      for (const chatId of subscribers) {
        try {
          await bot.sendMessage(chatId, message, {
            parse_mode: "HTML",
            disable_web_page_preview: true,
          });
        } catch (err) {
          console.error(`[${new Date().toISOString()}] ⚠️ Error sending to ${chatId}: ${err.message}`);
        }
      }

      if (LOG_TO_FILE) {
        const logEntry = {
          time: new Date().toISOString(),
          trade,
        };
        fs.appendFileSync("./whale_trades.log", JSON.stringify(logEntry) + "\n");
      }
    }

  } catch (err) {
    console.error(`[${new Date().toISOString()}] ❌ Error fetching trades: ${err.message}`);
  }
}

// Schedule the job
cron.schedule(`*/${POLL_INTERVAL_MINUTES} * * * *`, checkPolymarketWhales);
console.log(`[${new Date().toISOString()}] 🕒 Whale Alert checker scheduled every ${POLL_INTERVAL_MINUTES} minute(s).`);
