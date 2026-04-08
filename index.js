const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const fs = require("fs").promises;

const API_URL = process.env.API_URL;
const HSB_ROOT = path.join(__dirname, "HSB");
const DATA_PATH = path.join(__dirname, "data.json");
const DELAY_MS = 5_000;

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"]);

function randomPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function mimeFromExt(ext) {
  const m = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
  };
  return m[ext.toLowerCase()] || "application/octet-stream";
}

/** Liệt kê tất cả ảnh trong thư mục topic (gồm cả thư mục con), sắp xếp ổn định. */
async function listImageFilesRecursive(dir) {
  const files = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...(await listImageFilesRecursive(full)));
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (IMAGE_EXT.has(ext)) files.push(full);
    }
  }
  return files.sort();
}

/** Chuỗi đặt trong nháy đơn kiểu bash: 'a''b' = a'b */
function shSingleQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Lệnh curl tương đương (bash / Git Bash). Đường dẫn file dùng dạng gạch chéo.
 */
function buildCurlEquivalent(apiUrl, item, imagePath, token) {
  const abs = path.resolve(imagePath).split(path.sep).join("/");
  const fileName = path.basename(imagePath);
  const lines = ["curl -sS -X POST \\", `  ${shSingleQuote(apiUrl)} \\`];
  if (token) {
    lines.push(`  -H ${shSingleQuote(`Authorization: Bearer ${token}`)} \\`);
  }
  for (const [key, val] of Object.entries(item)) {
    if (key === "file") continue;
    if (val === undefined || val === null) continue;
    lines.push(`  -F ${shSingleQuote(`${key}=${String(val)}`)} \\`);
  }
  lines.push(
    `  -F ${shSingleQuote(`file=@${abs};filename=${fileName};type=${mimeFromExt(path.extname(imagePath))}`)}`,
  );
  return lines.join("\n");
}

function buildFormData(item, imagePath, buffer) {
  const fileName = path.basename(imagePath);
  const formData = new FormData();
  for (const [key, val] of Object.entries(item)) {
    if (key === "file") continue;
    if (val === undefined || val === null) continue;
    formData.append(key, String(val));
  }
  const blob = new Blob([buffer], {
    type: mimeFromExt(path.extname(imagePath)),
  });
  formData.append("file", blob, fileName);
  return formData;
}

async function main() {
  const raw = await fs.readFile(DATA_PATH, "utf8");
  const topicsData = JSON.parse(raw);
  const byTopic = Object.fromEntries(topicsData.map((t) => [t.topic, t.items]));

  const dirs = (await fs.readdir(HSB_ROOT, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  if (dirs.length === 0) {
    console.error("Không có thư mục con trong HSB/");
    process.exit(1);
  }

  const token = process.env.TOKEN;

  /** Mỗi phần tử = một ảnh cần upload (topic + items + đường dẫn ảnh). */
  const jobs = [];
  for (const topic of dirs) {
    const folderPath = path.join(HSB_ROOT, topic);
    const items = byTopic[topic];
    if (!items || items.length === 0) {
      console.warn(
        `Bỏ qua "${topic}": không có items tương ứng trong data.json`,
      );
      continue;
    }
    const images = await listImageFilesRecursive(folderPath);
    if (images.length === 0) {
      console.warn(`Bỏ qua "${topic}": không có file ảnh trong thư mục`);
      continue;
    }
    for (const imagePath of images) {
      jobs.push({ topic, items, imagePath });
    }
  }

  if (jobs.length === 0) {
    console.error("Không có thư mục nào đủ dữ liệu (items + ảnh) để gửi.");
    process.exit(1);
  }

  console.log(`Tổng ${jobs.length} ảnh sẽ được gửi (mỗi ảnh một request).\n`);

  for (let i = 0; i < jobs.length; i++) {
    const { topic, items, imagePath } = jobs[i];
    const base = randomPick(items);
    const item = { ...base };
    delete item.file;
    const buffer = await fs.readFile(imagePath);
    const formData = buildFormData(item, imagePath, buffer);

    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    console.log(
      `[${i + 1}/${jobs.length}] POST topic="${topic}" file="${path.basename(imagePath)}" title="${(item.title || "").slice(0, 50)}..."`,
    );
    console.log("\n--- curl tương đương (multipart) ---\n");
    console.log(buildCurlEquivalent(API_URL, item, imagePath, token));
    console.log("\n--- kết thúc curl ---\n");

    const res = await fetch(API_URL, {
      method: "POST",
      body: formData,
      headers,
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`  Lỗi HTTP ${res.status}:`, text.slice(0, 500));
    } else {
      console.log("  OK:", text.slice(0, 300));
    }

    if (i < jobs.length - 1) {
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
  }

  console.log(`Hoàn tất: đã xử lý ${jobs.length} ảnh trong HSB/.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
