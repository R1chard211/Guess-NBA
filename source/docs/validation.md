# 验证记录 · 猜球星联机

## 本地（shaper dev）

- 单机：筛选页显示球员库 323 人，猜中流程正常。
- 联机模式：创建房间得到房间码；另一标签页 `?player=` 加入；双方准备后开局；同一目标、各自猜测与提示；先猜中者看到「已猜中」。
- 匹配模式：两名玩家 `joinOrCreate` 进入同一局。
- 匹配补位：单人等待约 12 秒后补入「电脑对手」（界面标明电脑，不是真人）。
- 截图目录：`/workspace/guess-nba-update/online/`。

## 尚未验证（需开通云服务后）

- `shaper cloud create` 网页确认开通
- `shaper cloud deploy --service battle`
- 真机双端经平台预览/发布环境的联机
