# Relate by Neo4j Hackathon 2026 研究與選題紀錄

研究截止 2026 年 12 月 1 日。研究和產品使用公開資料及本機運算。

## 規則與主辦方

台灣時間截止為 **2026 年 12 月 12 日上午 10 點**，換算自 12 月 11 日 18:00 PST。正式規則要求新專案在競賽期間開始，可以在揭露後重用個人程式碼和開源依賴。隊伍為 1 至 4 人，前三名每隊各得一件硬體。資格另受居住地、年齡、利益關係和其他正式條款限制。公開 GitHub repo 必須標上 `relate` 並維持公開到評審與頒獎公告結束。正式規則允許「不超過兩分鐘的影片」或可操作連結，首頁的清單另寫 1–2 分鐘影片，正式條款載明衝突時以正式規則為準。首頁也要求評審可檢查持久圖，本專案提供 `.rl`。需揭露重要 AI 使用、Relate 功能與第三方工具。 [正式規則](https://relate.devpost.com/rules) · [首頁清單](https://relate.devpost.com/)

配分是 Relate 與關聯脈絡 30、功能與完整度 25、實用性 20、重現與文件 15、創意 10。同分以同一標準重評。Neo4j 公告把賽事定位為 Relate 在 NODES 2026 發表時的採用與再利用展示，專題應呈現人、應用或代理如何利用原本難以看出的關係。這與選擇技術數量無直接關係。前一場 Aura Agent Hackathon 表揚 ConspiracyGraph 對隱藏關係的揭露，第二名 RegulatoryRisk 以實際決策用途與圖設計獲肯定。這是同主辦方的公開案例，賽制與本場不同。 [主辦方公告](https://neo4j.com/blog/graph-database/announcing-the-relate-by-neo4j-hackathon-2026-build-ai-agents-on-an-embedded-graph-database/) · [Relate 產品發布](https://neo4j.com/press-releases/announcing-relate-by-neo4j/) · [Aura 競賽結果](https://community.neo4j.com/t/aura-agent-hackathon-winners-announced/79568)

## 八位評審的公開背景

下列產品能力是依背景選擇的可查驗證據。個別評分偏好與此賽事的歷屆個人評分紀錄未公開。

| 評審 | 公開的技術、產品或開發者背景 | 對應產品證據 |
|---|---|---|
| Michael Hunger | Neo4j 產品創新副總裁，長期參與開源 Neo4j、圖資料庫架構及 GenAI。 [NODES 簡介](https://neo4j.com/nodes/speakers/michael-hunger/) | 同一設備連到所有方向通道，提供 Cypher 和原始 ID 直接查驗。 |
| Andreas Kollegger | 開發者推廣主管。NODES 簡介提到 NASA 科學任務軟體及尚比亞醫療資訊系統，也公開談過 AI 資料層。 [NODES 簡介](https://neo4j.com/nodes/speakers/andreas-kollegger/) · [資料層訪談](https://www.odbms.org/2025/10/on-the-4-properties-for-the-data-layer-of-ai-applications-qa-with-andreas-kollegger/) | 以乘客實際問題作為入口，畫出故障前後路徑，保留資料來源辨識。 |
| William Lyon | AI Innovation 資深產品經理，著有 Full Stack GraphQL Applications，公開開發地理應用與圖 API。 [個人技術網站](https://lyonwj.com/) · [Manning 著作](https://www.manning.com/books/fullstack-graphql-applications) | 用樓層與方向清楚描述轉乘，MCP 工具與網頁使用同一計算。 |
| Oskar Hane | Neo4j 資深工程師，Relate 貢獻與發布紀錄可直接檢查。其公開專案包含 TypeScript、Rust 與本機代理工具。 [GitHub](https://github.com/oskarhane) · [Relate 發布紀錄](https://github.com/relatedb/relate/releases) | 鎖定雙環境引擎版本，持久檔、worker 與實際 stdio 呼叫均可重現。 |
| Yaru Lin | 產品經理，關注 agent-led growth、AI 基礎設施及代理服務，曾在搜尋、資料庫與分析領域工作。 [NODES 簡介](https://neo4j.com/nodes/speakers/yaru-lin/) | 讓搜尋解析設備和站點名稱，再以有明確輸入和可驗證結果的工具取得路線。 |
| Kate Smith | AI 開發者與產品行銷，曾在 Google、Stack Overflow 與 SADA 工作。NODES 有連結真實使用情境與圖資料系統的公益案例。 [NODES 簡介](https://neo4j.com/nodes/speakers/kate-smith/) | 第一個畫面即顯示正常時間和最壞繞行的取捨，資料與模型限制一併可查。 |
| Jennifer Reif | 資深開發者推廣人員，公開教材涵蓋 Spring Data、Cypher 與圖形應用，亦有 Java GraphRAG 實作。 [Neo4j 訪談](https://neo4j.com/blog/cypher-and-gql/5-minute-interview-jennifer-reif-developer-relations-engineer-neo4j/) · [GraphAcademy 教材](https://graphacademy.neo4j.com/courses/app-spring-data/) | 一條安裝路徑、預載案例與可拆開的步驟證據。 |
| Stephen Chin | 開發者關係副總裁、LF AI & Data Foundation 會議主席，公開著作及演講涵蓋開發者工具、DevOps 與 GraphRAG。 [NODES 簡介](https://neo4j.com/nodes/speakers/stephen-chin/) · [O’Reilly 著作](https://www.oreilly.com/library/view/devops-tools-for/9781492084013/colophon01.html) | 免帳號瀏覽器入口、可重跑基準、可嵌入的 MCP。 |

## 方向與同場比較

逐頁檢查公開 gallery 的六頁，取得 139 筆不重複作品卡片。再讀取與選題、競爭門檻直接相關的作品頁、原始碼或可試用入口。公開名單會隨截止日期增加。 [作品庫](https://relate.devpost.com/project-gallery)

| 方向 | 關係能改變的判斷 | 選擇依據 |
|---|---|---|
| 程式修正、議題分流 | 議題、修補歷史及共改檔案推回變更範圍 | Groundwork 已把混合檢索、時序回放、MCP 和與 grep 對照做得很深。公開賽道還有 CodeContext Graph、SpecGraph、specrot 和 Spillikin。規格或稽核工具需額外證明使用者結果，不宜只加一個資料來源。 |
| 採購或供應商替代 | 同一上游風險可同時影響看似互補的供應商 | [Open Contracting Data Registry](https://data.open-contracting.org/) 有公開採購資料，承包決標紀錄通常不足以確認實物依賴或替代可行性。將推論冒充已知供應關係會削弱驗證。 |
| 科研工作流修復 | 執行工件、步驟版本、參數與替代工具決定能否重跑 | [Workflow Run RO-Crate](https://www.researchobject.org/workflow-run-crate/) 與 [Snakemake](https://snakemake.github.io/) 已解決相鄰的 DAG 與 provenance 問題。跨工具等價性需要獨立驗證，否則容易停在影響圖。 |
| 展品借展替代 | 同一保存條件與限制可阻擋多個方案，替代應保留敘事與展期 | [Linked Art](https://linked.art/model/exhibition/) 提供實體關係，真正限制條件如場館、保險和運輸容許值取決於未公開紀錄。 |
| 站內無階轉乘 | 同一電梯控制多條方向不同的通道，故障發現的時點決定已走的路能否復原 | [MBTA Pathways](https://github.com/mbta/gtfs-documentation/blob/master/reference/gtfs.md#pathwaystxt) 和 [LAMP](https://performancedata.mbta.com/) 提供可對應的公開拓撲與公告。場景容易操作，而且可用獨立演算法覆核。 |

**Groundwork。** 查閱原始碼 `6f6f21a` 的 `src/analyze.ts`、資料、README 和已建站點。它將議題與 PR 的字詞/向量檢索連至修補檔案、共改和知情人，時間重放限制可用 PR。實際在本機載入已發布介面，看到 hono #2550 的回放命中一個實際修補檔案並標示 PR #2585。其跨三庫、時間切分、未來封存預測與 agent 對照為作者公開結果，個別數據未全部復跑。其優勢是外部驗證範例與證據層次。Switchstep 的實驗應能同樣由單一入口產生可追查輸出。 [投稿](https://devpost.com/software/groundwork-duek4f) · [原始碼](https://github.com/Farouk1901/groundwork) · [回放](https://farouk1901.github.io/groundwork/?repo=honojs%2Fhono&q=2550&replay=1)

**Relating。** 查閱原始碼 `627387a` 的遷移與相容性文件、伺服器整合測試和掃描器。它以核准、相容性檢查、Bolt 傳輸、驗證及版本水位支撐 Relate 到 Aura 的生產遷移，並提供 GraphRAG、SDK 與 MCP。現成文件展示 fake-Bolt 與真實 Neo4j 的測試路徑。開發工作區需要配置 AI 服務，遷移需目的端，這裡以公開程式碼和其作者記錄比較。重點是完整接上實際採用路徑。Switchstep 用離線匯入、原生圖檔和瀏覽器同一查詢支撐另一種採用需求。 [投稿](https://devpost.com/software/relating) · [原始碼](https://github.com/dhirajpatra/relating) · [遷移 API](https://github.com/dhirajpatra/relating/blob/main/docs/api/migration.md)

**StepFree Relay。** 同場最直接的對手。原始碼 `8a2790f` 以 Relate WASM 查詢虛構的跨站車程、月台、電梯與樓層，最少修復設備數再按快慢排序，也能標示設備狀態尚未確認。公開站點實際執行後，Civic Clinic 初始結果為 25 分鐘，比正常車程多 7 分鐘，介面指出 Union 電梯是原因。Switchstep 的競爭主張聚焦於「到達故障點才得知停用」的事前規劃、拆解已走路程與回程，以及用真實 GTFS/警報直接計算站內影響。StepFree Relay 的虛構鐵路車程也涵蓋跨站搭乘。 [投稿](https://devpost.com/software/stepfree-relay) · [Cypher 原始碼](https://github.com/Gacaca6/stepfree-relay/blob/main/src/graph.js) · [作品](https://gacaca6.github.io/stepfree-relay/)

**其他值得注意的案例。** Common Cause 以共因解釋衛星多告警。Context Cut 用語境約束修補剪輯。Forebear 從 FDA 資料追跨代設計召回，Spillikin 專注欄位層級的 blast radius。這些作品顯示單一決策的明確前後差異能留下記憶點。作品頁提供初步定位，未逐一重跑。 [Common Cause](https://devpost.com/software/common-cause) · [Context Cut](https://devpost.com/software/context-cut) · [Forebear](https://devpost.com/software/forebear) · [Spillikin](https://devpost.com/software/spillikin)

MBTA 的 OPMI 已用 GTFS 與 LAMP 改善站級無障礙統計，並指出入口間的戶外連接是 GTFS Pathways 的涵蓋缺口。Switchstep 保留這個邊界，將不同入口視為替代端點，並用有日期的班表驗證可行的跨站折返。對照官方公告時，資料缺口與資料矛盾都保留為可檢查的結果。 [MBTA OPMI](https://www.opmidatablog.com/latest-posts/measuring-access) · [資料重放](recovery.md)

## 商業產品、開源與研究

| 對照 | 已有能力 | Switchstep 可檢驗的不同任務 |
|---|---|---|
| Citymapper 與 TfL | Citymapper 提供門到門 step-free 選項。TfL 使用設備故障通報技術更新規劃資料。 [Citymapper](https://content.citymapper.com/news/2519/step-free-routing) · [TfL](https://tfl-newsroom.prgloo.com/news/tfl-rolls-out-new-fault-reporting-technology-in-tube-station-lifts-to-improve-journey-planning-for-people-with-access-needs) | 在同一站體和同一假設下，測量設備故障的**發現位置**對轉乘的代價。未直接量測商用品效能或真實到達時間。 |
| OpenTripPlanner | 成熟的開源多模式路由，提供無障礙限制、未知資訊代價與轉乘配置。 [原始碼](https://github.com/opentripplanner/OpenTripPlanner) · [無障礙文件](https://docs.opentripplanner.org/en/latest/Accessibility/) | 採用相同拓撲上「最快路線加到點後最短重算」的算法對照。這是合理控制條件，不代表 OTP 的完整產品結果。 |
| UnlockedMaps | ASSETS 2022 論文記錄六城 2,336 站、23 個月。其兩種畫面呈現站點狀態、替代設施與停用歷史，使用者研究量測感受與可用性。 [論文](https://orsonxu.com/wp-content/uploads/publications/ASSETS22_UnlockedMaps.pdf) · [研究團隊](https://sea-lab.space/publication/sharif-unlockedmaps-2022/) | 對同一站內的每個方向單獨重建可達性和回復路徑。使用者研究證據目前強於 Switchstep，本專案已有的是拓撲實驗。 |
| 設備狀態服務 | 即時設備狀態頁與長期 uptime 能回答「這台電梯是否運作」。 [Is the elevator working?](https://www.istheelevatorworking.com/boston?station=place-dwnxg) · [Elevator Uptime](https://www.elevatoruptime.com/building/1174100c-087e-472b-8619-d983feae7905) | 一筆設備通知在 Relate 中可展開成被封路的方向，再歸因到入口與月台。 |
| Canadian Traveller Problem | 標準型在抵達相鄰頂點時才揭露阻斷。研究證明一般及若干相依變體的複雜度，討論已知阻斷機率與多重阻斷。 [Fried 等](https://arxiv.org/abs/1207.4710) | 站內依物理設備分組的有向邊，在一台設備可能於任一嘗試點故障的限制下，可用反向最短路與單調可行性檢查算出精確 minimax。屬於限制模型的工程化，未宣稱解出一般問題。 |
| 大眾運輸中斷下的 robust route recommendation | Mo 等將需求不確定性建模，對 CTA 已知服務中斷的擁擠和需求分配做回放，使用保守需求集合和費用預算。 [原論文](https://arxiv.org/abs/2201.01437) | Switchstep 模型的不確定性位在尚未揭露的站內設備可用性，目標是個人可行落點與最長繞行。 |

MBTA 本身已把冗餘電梯列入公共改善計畫，包含 Downtown Crossing #998、#999。這提供設備級關係具有實務價值的獨立背景。模型重放的 53 筆公告均以通知生命期作時間依據，沒有實測故障起迄，不能推估真實旅客抵達電梯時的知悉狀態。 [MBTA 改善項目](https://mbta.getanchor.io/projects/accessibility-improvements.html)

## 技術決策與目前邊界

Relate 選用 v1.5.0，查閱該標籤底下的 WASM binding、Hybrid Search ADR 0379、預覽設定 ADR 0719、原生 Node binding 和 MCP 規格。WASM 可傳入 typed preview 設定，因而瀏覽器直接執行 `SEARCH ... COMBINE ... USING WRRF`。原生 Node binding 1.5.0 用環境選項開啟相同功能，保留可讀的單檔。通道投影和公告視窗透過參數化 Cypher 運算，路由用同一份 JavaScript 在 WASM worker 或 native Node 進程計算。把每條候選路線都交給可變長路径枚舉會增加成本，反向最短路只需每台設備一棵樹。MCP 提供有明確任務範圍的工具。 [Relate v1.5.0](https://github.com/relatedb/relate/releases/tag/v1.5.0) · [Hybrid ADR](https://github.com/relatedb/relate/blob/v1.5.0/docs/adr/0379-hybrid-search-combine.md) · [WASM binding](https://github.com/relatedb/relate/blob/v1.5.0/surfaces/relate-wasm/src/bindings.rs) · [MCP 規格](https://github.com/relatedb/relate/blob/v1.5.0/docs/api/mcp/spec.md)

第一輪模擬顯示 minimax 能減少等待與折返，擱淺組合仍相同。因此產品將「縮短最壞繞行」與「已知設備關閉造成的斷線」各自給出明確證據。官方快照發現兩個方向使用相異設備 ID，匯入時隔離這些通道，改善配對數從 231 降到 174。產品與文件均採隔離後結果。[驗證方法與對照](evaluation.md)

兩個獨立歷史期間各用原期間的站體、班表與公告，重放新增的 69 個停用視窗。611 個斷開的入口與月台配對中，349 個可改用另一個入口。51 個站內已無可達出口的月台案例中，16 個可透過兩段以內的班表車程抵達原站另一個出口。Copley 的公告與 GTFS 矛盾另作為可追查的案例保留。[歷史期間驗證](recovery.md)

現有外部證據涵蓋公共拓撲、實際公告和可重複的同條件演算法對照。外部乘客試用、實地計時、日後新投稿和正式評審分數仍無資料。


## 2026-12-02 第五輪複核

官方評分為 Relate 與關聯情境 30 分、功能完整度 25 分、實用性 20 分、文件與可重現性 15 分、創意 10 分。台灣截止時間為 2026 年 12 月 12 日上午 10:00。規則接受可操作的 Demo 連結，要求公開 GitHub 倉庫有 `relate` 主題，並在提交中說明 Relate、第三方與 AI 工具的用途。Switchstep 的公開倉庫已具備主題與可執行網頁。 [官方規則](https://relate.devpost.com/rules) · [評分標準](https://relate.devpost.com/) · [Switchstep 倉庫](https://github.com/cs113062273-bot/Switchstep)

| 同場作品 | 公開做法與對 Switchstep 的比較 |
|---|---|
| Groundwork | 作者公布跨三個程式庫的 703 個留出案例，提供可重現的議題回放。Switchstep 可用逐案公告、班表與原始圖關係提供同類型的檢查入口。 [投稿](https://devpost.com/software/groundwork-duek4f) |
| Prometheus | 作者以 945 萬件美國專利做歷史預測，明確限制查詢可見的時間。Switchstep 的回放也區分當時可見狀態與使用完整時間窗的事後上界。 [原始碼與實驗](https://github.com/Rishikoli/prometheus) |
| GraphSentinel | 用圖追查代理輸出內容的資料傳遞關係。Switchstep 的 Evidence 將同一原則用於站內通道、設備和有日期的列車班次。 [原始碼](https://github.com/kaustubh-darekar/GraphSentinel) |
| Spillikin | 根據 SQL 欄位級依賴預覽變更影響。Switchstep 的 Impact 矩陣把設備條件變更對照到各入口與月台的可達性。 [投稿](https://devpost.com/software/spillikin) |
| Crosswalk | 把每項稽核結論連到可重跑的圖路徑。作者以同一模型回覆 20 個問題，自報圖模式答對 19 題，試算表模式答對 9 題。 [投稿與比較](https://devpost.com/software/crosswalk-audit-prep-ai-that-answers-with-receipts) |
| StepFree Relay | 同樣在瀏覽器使用 Relate 決定無階交通路線，並可比較需要修復的設備組合。Switchstep 的差異在於真實 MBTA 歷史公告、抵達故障點時的已耗成本與時刻表折返。 [原始碼](https://github.com/Gacaca6/stepfree-relay) |

表中競品評估數字由作者公布。Switchstep 的[時間相依實驗](temporal.md)把重查設備後的改善與原有班表能力直接對照。30 個受阻月台案例中，抵達由 11 增至 17。六個新增抵達都能藉由等候站內電梯重開完成，共同抵達的 11 個案例也沒有更快。現有資料能證明設備狀態會改變路徑可行性，未測得時間相依聯合搜尋相對於既有班表與站內等候組合的額外增益。

### 公開版與本機效能

以 Chromium 重跑公開版 `df3f8c7` 的六個案例與五個工作區，驗證 1366×768、1440×900 和 1920×1080 的操作。第五輪在本機 production build 重跑同樣流程，另驗證時間範圍、採用、對應證據與矩陣。 [公開 Demo](https://cs113062273-bot.github.io/Switchstep/)

| 1440×900，點擊至可操作 | 公開版 `df3f8c7` | 第五輪本機 production build（兩次量測） |
|---|---:|---:|
| 單次切換中位數（12 組） | 148.1 ms | 130.3–135.3 ms |
| 單次切換第 95 百分位 | 356.7 ms | 325.9–332.7 ms |
| 連點中最後一個選擇的中位數（5 組） | 185.2 ms | 160.0–165.0 ms |
| 連點最慢一組 | 1909.3 ms | 1874.6–1916.0 ms |

本機最慢一組選中的案例是 Nov 28 notice，會等班表搜尋完成。量測包含資料與分析都就緒的時間。班表載入改為按批次讓出 Worker，普通站內查詢可在批次間執行。測試在本機送出 20 筆取消，其中 4 筆是班表請求，收到 18 筆取消後才送達的回覆，最終選取及畫面維持正確，且量測期間無主執行緒長任務。同步運算已開始時仍可能耗時至該次查詢結束。公開與本機的資料傳輸路徑不同，樣本量有限。使用 [切換量測腳本](../scripts/switching-benchmark.mjs) 可重跑。


## 2026-12-06 第六輪：對標競品後的補強

依使用者提供的競品研究（Chokepoint Lab、FloorProof、BlastRadius、KidneyLoop、AIP），逐項核對現有功能後只補缺口。競品數字均為作者自報，未用作 Switchstep 的結果。

| 對標 | 已有 | 本輪補上 |
|---|---|---|
| BlastRadius：獨立驗證與 Baseline | 復原、搜尋、時間相依三組 benchmark | `npm run bench:verify`：與 Relate、`routing.js` 都不共用程式的 oracle（heap Dijkstra、窮舉簡單路徑、窮舉子集）。29,916 個路由情境、4,454 組 minimax（1,137,451 條路徑）、5,722 個最小修復案例、199 台電梯的影響數，全部 0 差異。 [驗證](verification.md) |
| Chokepoint Lab：Native/WASM 一致性與效能 | 兩種執行環境共用 Cypher | 90 站拓撲與依賴、53 筆公告、16 筆搜尋在兩引擎間逐列比對，0 差異；分查詢類型記錄 p50/p95/p99 延遲。 |
| AIP：可稽核的執行依據 | Evidence 顯示通道關係 | Evidence 列出本次結果實際執行的 Cypher、參數、列數、Relate 耗時與計畫快取命中。 |
| FloorProof：3D 改變狀態並同步更新 | 3D 點選電梯、聚焦 | 在 3D 電梯彈窗與 Impact 直接關閉／重開電梯，路線、復原、風險、矩陣與 Evidence 一起重算；瀏覽器驗證涵蓋此流程。 |
| KidneyLoop：最小修復集合 | `restoration()` 已存在 | 以窮舉子集驗證正確性；MCP 新增 `rank_critical_lifts`。 |
| Crosswalk：同模型有無圖工具的對照 | 無 | `npm run eval:agent`：本機 qwen2.5:7b 以引擎真值評分。首輪暴露原工具的介面問題（只收 ID、錯誤訊息不給可用選項、同名月台跨站），改善 MCP 後另以未用過的 22 站產生 27 題留出集：無工具 11/27、原工具 16/27、改善後 25/27。 [代理評估](agent-eval.md) |

介面改為淺色主題，矩陣副標改寫為明確的變化數（例如「336 entrance → platform connections lost」）。尚未取得真人使用者測試，這項依使用者指示不在本輪範圍。
