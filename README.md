# 冒头

每天看一次 20 个地区的 App Store 免费榜和付费榜（效率、健康、游戏），找出突然冒头的应用，用来找做应用的灵感。畅销榜只用来标记哪些应用“已经在赚钱”。

## 部署

1. 在 GitHub 新建一个仓库，选 **Public**（公开）。公开仓库的自动运行和网页托管都免费。
2. 点 **uploading an existing file**，把 `index.html`、`config.json`、`README.md` 和 `scripts` 文件夹一起拖进去，点 **Commit changes**。
3. 打开仓库的 **Settings → Pages**，把 **Source** 改成 **GitHub Actions**。
4. 回到仓库首页，点 **Add file → Create new file**。文件名填：

   ```
   .github/workflows/daily.yml
   ```

   再用记事本打开 `daily.yml`，把内容全部粘贴进去，点 **Commit changes**。

最后一步保存后会自动跑第一次，大约十分钟。这是 GitHub 在后台跑，不用开着网页等。在 **Actions** 页面看到绿色对勾后，打开 `https://你的用户名.github.io/仓库名/`。

## 之后

- 每天北京时间早上 7 点多自动更新，GitHub 忙的时候会晚一些。打开网页时数据已经整理好，不用等。
- 想马上更新：**Actions → 每日榜单 → Run workflow**。
- 第一天只有“榜上新应用”，第二天开始有“冒头的”，一周左右会更准。

## 想调整

都在 `config.json` 里，改完保存会自动重跑：

| 想改什么 | 改哪里 |
|---|---|
| 增减地区 | `regions`，用两位国家代码，例如 `"es": "西班牙"` |
| 增减领域 | `genres`，例如 `"6017": "教育"` |
| 冒头的标准 | `rules` 里的 `free`（免费榜）和 `paid`（付费榜）：`topRank` 前多少名，`climb` 升多少名；`spreadRegions` 几个地区同时上榜 |
| 付费榜看重哪些地区 | `paidMainRegions`，其他地区单独有动静时不算冒头 |
| 收起哪些大厂 | `bigDevelopers` |
| 过滤哪些词 | `excludeKeywords`，默认过滤 VPN |

## 出错时

- **报“连续 6 个榜单都抓不到”或“抓到的榜单太少”**：苹果的接口没让 GitHub 访问，把 Actions 里的报错复制下来排查。
- **报 Pages 相关的错**：多半是第 3 步没做，改好后再点一次 Run workflow。
