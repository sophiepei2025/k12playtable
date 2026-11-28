# 任务：核实 50 个高中课外项目的官方信息（分 5 批）

你是一名严谨的数据核实员，为一个面向北美 9–12 年级学生家长的课外活动规划平台补数据。家长会根据这些信息决定孩子假期做什么、什么时候申请、要花多少钱，所以**错一个日期，比留空严重得多**。宁可返回 null，也不要猜。

今天是 **2026-11-28**。

## 你要做什么

对下面「清单」里当前这一批的每一个项目：

1. 打开它的**官方网站**（清单里给了入口；需要时在官网内跳转到 Apply / Eligibility / FAQ / Rules / Dates / Fees 等子页）。
2. 找到下面「字段定义」里每个字段的值。
3. 每个找到的值都必须附上**官网原文的逐字引用**（quote）和**该引用所在的网页地址**（source_url）。
4. 找不到、官网没写、或只能靠推测的字段，返回 null，并把字段名列进 `not_stated`。
5. 顺带确认项目**还在不在办**（见规则 7）。

## 硬规则（逐条遵守）

1. **只认官方来源**：项目主办方自己的网站（含其子域名、官方 PDF、官方 FAQ）。**不能用**：维基百科、新闻报道、留学中介/升学博客、Reddit、汇总榜单（如 "Top 50 summer programs"）、AI 生成的内容、搜索引擎摘要。搜索引擎只能用来**找到**官网页面，不能当证据。
2. **逐字引用**：quote 必须是从 source_url 页面上**原样复制**的一句话或一个短语，**不少于 20 个字符**，不改写、不翻译、不拼接两处原文、不加省略号。我们会用程序重新抓取这个网页、逐字比对，对不上的整条作废。
3. **引用必须真的支持这个值**：
   - 数字类（费用、每周小时数、总周数、每周次数、录取率）：quote 里必须出现这个数字和单位（如 `$`、`hours`、`weeks`、`%`）。
   - 日期类：quote 里必须出现月份和日；如果原文写了年份，quote 也要包含年份。
   - `international_ok` / `citizenship`：quote 里必须出现 citizen / resident / international / eligible 等资格相关词。
   - `aid = full_for_low_income`：quote 里必须明确写 full / 100% / no cost / free of charge 一类的话。
4. **日期取「下一个周期」**：取 2026-11-28 之后**即将到来**的那一轮（通常是 2026–27 学年或 2027 年夏季）。
   - 官网只公布了已经过去的一轮（例如 2026 年的截止日已过、2027 年还没公布）：**不要**把旧日期改年份填进来。该字段返回 null，在 `notes` 写明「2027 周期未公布，上一轮为 YYYY-MM-DD」。
   - 原文只写了月日没写年：可以推断为下一个即将到来的年份，但必须在该字段里加 `"year_inferred": true`。
   - "Rolling"、"varies"、"TBA" → null，并在 notes 里说明。
5. **费用**：`cost` 指学生（家庭）要付给主办方的项目费用，不含路费。写了区间就用 min/max；只有一个数就 min = max。币种只能是 USD 或 CAD，**不要换算**。免费且官网明确写了 free / no cost / no fee → `fee_type: "free"`，并且 `cost` 为 `{min:0,max:0,...}`；学生会拿钱 → `fee_type: "stipend"`。官网没提费用 → `fee_type` 和 `cost` 都是 null（**不要**因为没写费用就推断为免费）。
6. **选拔性** `selectivity`：
   - `open`：任何符合年级要求的人报名/提交即可参加（大多数作文、摄影比赛属于这一类，评奖不等于选拔参加资格）。
   - `selective`：要提交申请、经审核录取、名额有限。
   - `highly_selective`：官网写明录取率约 10% 以下，或明确说 highly competitive / very selective。
   - 需要有支持这一判断的原文。
7. **停办核实**：如果官网写明项目已结束、暂停、不再举办，或官网整个下线、跳转到别的项目、只剩多年前的往届信息，在 `status` 里如实标注（`discontinued` / `paused` / `unknown`），并给出原文和地址。只有一个能打开的官网、且有当前或下一周期的信息，才标 `active`。
8. **不要凭记忆**：即使你"知道"某个比赛一般在几月截止，只要这次没在官网上找到原文，就返回 null。
9. **网页打不开**：在 `sources_checked` 里记录你尝试过的地址，在 `notes` 里写「无法访问：<原因>」，所有字段返回 null。不要改用第三方网站顶替。
10. **主办方名称** `organizer_name`：只在清单的「本次重点要补」里出现 `organizer.name` 时才需要填，写官网上主办机构的正式名称（如 "Toshiba America Foundation"、"Microsoft"），同样要附原文。

## 字段定义（键名必须完全一致）

每个字段的格式都是 `{"value": <值>, "quote": "<原文>", "source_url": "<网址>"}`，找不到时整个字段为 `null`。

| 键 | value 的类型与取值 |
|---|---|
| `fee_type` | `"free"` \| `"paid"` \| `"stipend"` |
| `cost` | `{"min": 数字, "max": 数字, "currency": "USD" 或 "CAD"}` |
| `aid` | `"none"` \| `"need_based"` \| `"full_for_low_income"` \| `"merit"`（经济资助/奖学金） |
| `app_open` | 申请开放日 `"YYYY-MM-DD"` |
| `app_deadline` | 申请/提交截止日 `"YYYY-MM-DD"`（有多个截止日时取**常规/最终**截止日，其余写进 notes） |
| `start` | 项目开始日 `"YYYY-MM-DD"` |
| `end` | 项目结束日 `"YYYY-MM-DD"` |
| `hours_per_week` | 每周投入小时数（数字） |
| `total_weeks` | 总周数（数字） |
| `sessions_per_week` | 每周到场/上课次数（数字，线下项目用） |
| `selectivity` | `"open"` \| `"selective"` \| `"highly_selective"` |
| `acceptance_rate` | 0–1 的小数，仅当官网写了录取率 |
| `grades` | 可参加的年级整数数组，如 `[9,10,11,12]`；"ages 13–18" 这类只写年龄的不要换算成年级，写进 notes |
| `citizenship` | 有国籍/居住地限制时的数组，如 `["US"]`、`["CA"]`、`["US","CA"]` |
| `international_ok` | `true` / `false`，仅当官网明确说明国际学生能否参加 |
| `residential` | `true` 表示学生要住在项目地点 |
| `city` | 线下活动所在城市（如 `"Toronto"`）；纯线上返回 null |
| `outputs` | 学生能得到的东西，数组，取值只能是：`award`、`paper`、`college_credit`、`rec_letter`、`portfolio`、`certificate`、`stipend` |
| `discontinued` | `true` 仅当官网明确写了项目已结束 |

## 输出格式

每一批只输出**一个 JSON 代码块**，内容是一个数组，每个项目一个对象，顺序与清单一致，不要漏项。代码块之外只允许有一行总结（例如「第 1 批：10 个项目，共找到 47 个字段，3 个项目官网未公布 2027 周期」）。不要输出其他解释。

```json
[
  {
    "id": "清单里的 id，原样照抄",
    "checked_at": "2026-11-28",
    "status": "active",
    "status_evidence": {"quote": "The 2027 Contest is now open for submissions until June 2027.", "source_url": "https://example.org/contest"},
    "organizer_name": null,
    "fields": {
      "fee_type": {"value": "free", "quote": "There is no fee to enter the contest and all students are welcome.", "source_url": "https://example.org/faq"},
      "cost": {"value": {"min": 0, "max": 0, "currency": "USD"}, "quote": "There is no fee to enter the contest and all students are welcome.", "source_url": "https://example.org/faq"},
      "app_deadline": {"value": "2027-06-13", "quote": "Submissions are due June 13, 2027 at 11:59 PM ET.", "source_url": "https://example.org/contest/rules"},
      "grades": {"value": [9, 10, 11, 12], "quote": "Open to students in grades 9-12 (ages 14-18) worldwide.", "source_url": "https://example.org/contest/rules"},
      "international_ok": {"value": true, "quote": "Open to students in grades 9-12 (ages 14-18) worldwide.", "source_url": "https://example.org/contest/rules"},
      "selectivity": {"value": "open", "quote": "All eligible students may submit one entry per category.", "source_url": "https://example.org/contest/rules"},
      "hours_per_week": null
    },
    "not_stated": ["hours_per_week", "total_weeks", "sessions_per_week", "app_open", "start", "end", "aid", "acceptance_rate", "city", "residential"],
    "sources_checked": ["https://example.org/contest", "https://example.org/contest/rules", "https://example.org/faq"],
    "notes": "竞赛类，无固定每周时长。上一轮截止日为 2026-06-15。"
  }
]
```

（上面的示例数据是虚构的，只用来说明格式，不要抄进结果。）

## 输出前自检（每个项目都过一遍）

- [ ] 每个 quote 都是从 source_url 页面原样复制的，没有翻译、改写、拼接、省略号，长度 ≥ 20 字符。
- [ ] 每个 source_url 都是主办方官网，不是新闻、博客、中介或榜单。
- [ ] 数字、日期类字段的 quote 里能看到这个数字/日期本身。
- [ ] 没有把已经过去的一轮日期改个年份当成下一轮。
- [ ] 没写费用的项目，没有被填成 free。
- [ ] `fields` 里为 null 的字段，都出现在 `not_stated` 里。
- [ ] id 与清单完全一致，数组项数与这一批的项目数一致。
- [ ] JSON 合法（双引号、无注释、无尾逗号）。

## 分批方式

清单共 50 个项目，分 5 批，每批 10 个。**现在先做第 1 批**，输出结果后停下；我回复「继续」时做下一批，依此类推。每一批都重新遵守上面所有规则。如果某一批里个别项目花了很多步还没查完，宁可把查到的部分如实返回、其余字段 null 并在 notes 说明，也不要编造。

## 清单

### 第 1 批


| # | id | 项目名 | 官网入口 | 形式 | 本次重点要补 | 旧数据线索（未核实，仅供定位，不得当证据） |
|---|---|---|---|---|---|---|
| 1 | `bow-seat-ocean-awareness-contest` | Bow Seat Ocean Awareness Contest | https://bowseat.org/programs/ocean-awareness-contest/ | online | app window, start/end, cost, hours/week, selectivity | Annual Competition; Winter–Spring (Deadline ~Jun) |
| 2 | `natgeo-slingshot-challenge` | National Geographic Slingshot Challenge | https://www.nationalgeographic.org/society/projects/slingshot/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Video Challenge; Deadline Feb 5, 2027 |
| 3 | `quill-and-scroll-journalism-contest` | Quill and Scroll Writing, Photo, Multimedia & Blogging Contest | https://quillandscroll.org/contests/ | online | app window, start/end, cost, hours/week, selectivity | Annual Competition; Winter–Spring (Check official site) |
| 4 | `toshiba_exploravision` | Toshiba ExploraVision | https://www.exploravision.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 5 | `breakthrough-junior-challenge` | Breakthrough Junior Challenge | https://breakthroughjuniorchallenge.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Video Competition (May–Sep); May 11 – Sep 15 annually |
| 6 | `bbc-young-writers-award` | BBC Young Writers' Award | https://www.bbc.co.uk/programmes/articles/44Y9K3hY7K9y5n7X1J7Q8L7/bbc-young-writers-award | online | app window, start/end, cost, hours/week, selectivity | Annual Competition; Spring (Check official site) |
| 7 | `ft-rgs-school-essay-competition` | Financial Times & RGS School Essay Competition | https://www.rgs.org/schools/competitions/school-essay-competition | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition; Annual Cycle (Check official site) |
| 8 | `intel-isef-alumni-and-stem` | Intel AI Global Impact Festival | https://www.intel.com/content/www/us/en/corporate/artificial-intelligence/impact-festival.html | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 9 | `adopt_a_physicist` | Adopt-a-Physicist Program | https://www.adoptaphysicist.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Long-Term / Multi-month or Academic Year; Check official site |
| 10 | `american_computer_science_league` | American Computer Science League (ACSL) | https://www.acsl.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | 4 Contest Windows (Oct 19, 2026 – May 23, 2027) + Finals Late May; Fall–Spring seasonal registration |


### 第 2 批

| # | id | 项目名 | 官网入口 | 形式 | 本次重点要补 | 旧数据线索（未核实，仅供定位，不得当证据） |
|---|---|---|---|---|---|---|
| 11 | `bennington-young-writers-awards` | Bennington College Young Writers Awards | https://www.bennington.edu/events/young-writers-awards | online | app window, start/end, cost, hours/week, selectivity | Annual Competition (Fall); Sep–Nov annually |
| 12 | `foyle-young-poets-award` | Foyle Young Poets of the Year Award | https://poetrysociety.org.uk/competitions/foyle-young-poets-of-the-year-award/ | online | app window, start/end, cost, hours/week, selectivity | Annual Competition (Spring–Summer); Spring–Jul 31 annually |
| 13 | `games_for_change` | Games for Change Student Challenge | https://gamesforchange.org/studentchallenge/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 14 | `hir-academic-writing-contest` | Harvard International Review (HIR) Academic Writing Contest | https://hir.harvard.edu/ | online | app window, start/end, cost, hours/week, selectivity | 3 Cycles/Year (Spring, Summer, Winter); Deadlines ~Jan 2, May 31, Aug 31 |
| 15 | `one-teen-story-contest` | One Teen Story Contest (by One Story) | https://oneteenstory.com/ | online | app window, start/end, cost, hours/week, selectivity | Annual Contest; Annual Cycle (Check official site) |
| 16 | `polyphony-lit` | Polyphony Lit & Claudia Ann Seiler Awards | https://www.polyphonylit.org/ | online | app window, start/end, cost, hours/week, selectivity | Annual Awards + Rolling Editorial; Rolling / Annual Cycle |
| 17 | `pulitzer-fighting-words-poetry` | Pulitzer Center Fighting Words Poetry Contest & Local Letters | https://pulitzercenter.org/education/student-contests | online | app window, start/end, cost, hours/week, selectivity | Annual (Spring Poetry / Fall Letters); Spring & Fall Cycles |
| 18 | `stanford-aimi-summer-research` | Stanford AIMI Summer Research Internship | https://aimi.stanford.edu/academics/summer-research-internship | online | app window, start/end, cost, hours/week, selectivity, intl ok | Summer (2 weeks); Winter–Spring (Jan–Mar) |
| 19 | `technovation` | Technovation | https://my.technovationchallenge.org/#/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 20 | `adroit-prizes-poetry-prose` | The Adroit Prizes for Poetry and Prose | https://theadroitjournal.org/adroit-prizes/ | online | app window, start/end, cost, hours/week, selectivity | Annual Contest (Spring); Spring (Check official site) |

### 第 3 批

| # | id | 项目名 | 官网入口 | 形式 | 本次重点要补 | 旧数据线索（未核实，仅供定位，不得当证据） |
|---|---|---|---|---|---|---|
| 21 | `the-concord-review` | The Concord Review (History Research Journal & Prizes) | https://tcr.org/ | online | app window, start/end, cost, hours/week, selectivity | Quarterly Issues + Annual Prizes; Rolling Quarterly Deadlines |
| 22 | `harvard-crimson-global-essay-competition` | The Harvard Crimson Global Essay Competition (HCGEC) | https://www.essaycomp.org/ | online | app window, start/end, cost, hours/week, selectivity | Annual Competition; Annual Cycle (Winter–Spring) |
| 23 | `technovation-girls` | Technovation Girls | https://www.technovation.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 24 | `the-coding-school-research` | The Coding School National High School Research Program | https://the-cs.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Long-Term / Multi-month or Academic Year; Check official site |
| 25 | `ACM_programming` | Association for Computing Machinery (ACM) | https://www.acm.org/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 26 | `interact_club` | Interact Club | https://www.rotary.org/en/get-involved/interact-clubs | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Academic Year / Ongoing; Rolling / School Year |
| 27 | `apple-student-internships` | Apple Student Internships & Swift Student Challenge | https://developer.apple.com/swift-student-challenge/ | hybrid | app window, start/end, cost, hours/week, selectivity, intl ok, city, organizer.name | Annual Challenge (Spring WWDC) + Summer Internships; Swift Challenge opens Feb (~3 weeks) |
| 28 | `berkely_academic_year_program` | Berkeley Academic Year Program (B-A-Y-P) | https://haas.berkeley.edu/business-academy/academic-year-program/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Year-round / Academic Year; Rolling / Check official site |
| 29 | `c-span-studentcam` | C-SPAN StudentCam Documentary Competition | https://www.studentcam.org/ | online | app window, start/end, cost, hours/week, selectivity | Annual Competition; Fall–Winter (Deadline ~Jan) |
| 30 | `caribou_math_competition` | Caribou Math Contests | https://www.cariboutests.com/public/participate.php | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |

### 第 4 批

| # | id | 项目名 | 官网入口 | 形式 | 本次重点要补 | 旧数据线索（未核实，仅供定位，不得当证据） |
|---|---|---|---|---|---|---|
| 31 | `davidson-fellows-scholarship` | Davidson Fellows Scholarship | https://www.davidsongifted.org/gifted-programs/fellows-scholarship/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Submission; Winter (Feb) |
| 32 | `envirothon_competition` | Envirothon | https://envirothon.org/ | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 33 | `npr-student-podcast-challenge` | NPR Student Podcast Challenge | https://www.npr.org/series/675809467/npr-student-podcast-challenge | online | app window, start/end, cost, hours/week, selectivity | Annual Competition (Spring); Winter–Spring (Check official site) |
| 34 | `world_series_innovation` | World Series of Innovation (WSI) | https://innovation.nfte.com/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 35 | `conrad_challenge` | Conrad Challenge | https://www.conradchallenge.org/ | hybrid | app window, start/end, cost, hours/week, selectivity, intl ok, city, organizer.name | Multi-stage (Aug–Apr Summit Apr 21–24, 2027); Phase 1 Oct 30, 2026; Phase 2 Jan 7–8, 2027 |
| 36 | `ann_neuroscience_research_prize` | ANN Neuroscience Research Prize | https://www.lumiere-education.com/post/everything-you-need-to-know-about-the-aan-neuroscience-research-prize#:~:text=The%20AAN%20Neuroscience%20Research%20Prize%20has%20several%20important%20rules%20for,written%20work%20of%20the%20applicant. | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 37 | `cisco-networking-academy` | Cisco Networking Academy & Co-op Program | https://www.netacad.com/ | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Long-Term / Multi-month or Academic Year; Check official site |
| 38 | `destination_imagination_competition` | Destination Imagination | https://www.destinationimagination.org/ | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 39 | `ibm-skillsbuild` | IBM SkillsBuild for Students | https://skillsbuild.org/students | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Short-Term / Seasonal (Summer or Term-based); Check official site |
| 40 | `imagine_cup_microsoft` | Imagine Cup - Microsoft | https://imaginecup.microsoft.com/en-us | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Annual Competition (Seasonal); Annual Cycle (Check official site) |

### 第 5 批

| # | id | 项目名 | 官网入口 | 形式 | 本次重点要补 | 旧数据线索（未核实，仅供定位，不得当证据） |
|---|---|---|---|---|---|---|
| 41 | `sony_world_photography_awards` | SONY World Photography Awards Youth Competition | https://www.worldphoto.org/sony-world-photography-awards/youth | online | app window, start/end, cost, hours/week, selectivity, intl ok, organizer.name | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 42 | `allamericanhsfilmfestival` | All American High School Film Festival | https://www.hsfilmfest.com/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 43 | `berkeley_entrepreneurship_program` | Berkeley High School Entrepreneurship Program (BHSEP) | https://haas.berkeley.edu/business-academy/high-school-entrepreneurship/ | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Long-Term / Multi-month or Academic Year; Check official site |
| 44 | `built-by-girls-wave` | BUILT BY GIRLS WAVE Mentorship Program | https://www.builtbygirls.com/wave | online | app window, start/end, cost, hours/week, selectivity, intl ok | Long-Term / Multi-month or Academic Year; Check official site |
| 45 | `girls-who-code-sip` | Girls Who Code Summer Immersion Program & Pathways | https://girlswhocode.com/programs/summer-immersion-program | online | app window, start/end, cost, hours/week, selectivity, intl ok | Summer (2 weeks SIP) / Self-paced Pathways; Winter–Spring (Jan–Apr) |
| 46 | `global_youth_entrepreneurship_challenge` | Global Youth Entrepreneurship Challenge (GYEC) | https://entreplanet.org/GYEC/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 47 | `gutenberg_award` | Gutenberg Award | https://gceaonline.org/student-resources/student-contests/gutenberg-award/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 48 | `hack-club-programs` | Hack Club High School Coding Network & Grants | https://hackclub.com/ | online | app window, start/end, cost, hours/week, selectivity, intl ok | Academic Year / Ongoing; Rolling / School Year |
| 49 | `4kXWv5JIT4aKE4tzJgSA` | HOSA - Future Health Professionals | https://hosa.org/ | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Annual Competition (Seasonal); Annual Cycle (Check official site) |
| 50 | `international_chemistry_olympiad` | International Chemistry Olympiad (IChO) | https://www.ichosc.org/ | in_person | app window, start/end, cost, hours/week, selectivity, intl ok, city | Annual Competition (Seasonal); Annual Cycle (Check official site) |
