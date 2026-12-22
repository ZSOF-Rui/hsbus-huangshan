# fixtures —— 真实抓包样本（离线单测用）

这些文件全部是 2026-10-20 夜间从各源站真实抓回的响应，用于**离线**验证适配器解析逻辑，
单测通过注入「按 URL 返回 fixture」的假 fetch 来跑，不需要外网。

> 抓取时间：2026-10-20 23:00-24:00（深夜，运营结束）→ 实时类接口返回空数组/空串，
> 因此 fixture 验证的是**响应格式与参数是否正确**，不是「有没有车」。
> 白天复验（约 6:30-19:00）后用 `tools/probe4.ps1` 覆盖抓取，再补「有车」字段断言。

| 文件 | 大小 | 说明 |
|---|---|---|
| `fixtures/01/00_login.json` | 53 B | login_rs_wx 成功响应 {code:0,value:token} |
| `fixtures/01/10_allline.json` | 598608 B | GetAllLine 全量 46 条（598KB，含双向站点经纬度） |
| `fixtures/01/20_linevehicle_503.json` | 44 B | GetLineVehicle 缺 direction→503 |
| `fixtures/01/21_linevehicle_d0.json` | 21 B | GetLineVehicle?lineId&direction=0 深夜空 |
| `fixtures/01/22_linevehicle_d1.json` | 21 B | GetLineVehicle?lineId&direction=1 深夜空 |
| `fixtures/01/30_lineinfo.json` | 128288 B | GetLineInfo?lineId=GUID（128KB，站点+轨迹点） |
| `fixtures/01/40_departtime_503.json` | 44 B | GetLineAllDepartTime 500/503 |
| `fixtures/01/50_station_vehicles.json` | 350 B | GetVehicleByStationId 站点→线路→RealVehicleList |
| `fixtures/01/53_fuzzy.json` | 997117 B | GetVehicleByStationFuzzy?stationName=火车站（997KB） |
| `fixtures/02/00_token.json` | 105 B | getToken 免登录 |
| `fixtures/02/01_area_all.json` | 1590 B | area/get/all |
| `fixtures/02/02_lines_341004.json` | 22913 B | line/get/areaCode?areaCode=341004 全量线路 |
| `fixtures/02/10_details_137_1.json` | 8842 B | details?areaCode&lineId=137&direction=1（含 GCJ+BD 双坐标） |
| `fixtures/02/11_details_137_no_direction.json` | 180 B | details 缺 direction→400 报文 |
| `fixtures/02/12_linecars_137_wrong.json` | 176 B | lineCars 用 lineId 顶 lineCode→400 |
| `fixtures/02/13_linecars_code.json` | 59 B | lineCars?lineCode=8001 深夜空 |
| `fixtures/02/04_lineName.json` | 7088 B | line/get/lineName 按名查线路 |
| `fixtures/02/05_siteNameLike.json` | 855 B | station/get/siteNameLike 站点模糊 |
| `fixtures/03/42_lines_404.json` | 153 B | 歙县城市 /shexian/waitbus/public/lines → 404 |
| `fixtures/03/44_shexian_index.html` | 7181 B | 静态壳仍 200（接口全在内网） |
| `fixtures/04/32_station_6001.html` | 36555 B | getStation 实时运行图页（内嵌轮询 URL 与解析逻辑） |
| `fixtures/04/40_linelist.html` | 49377 B | goToLinePage 跟 302 → LinePageStyle.jsp（33 条线路） |
| `fixtures/04/41_buspos_d0_empty.txt` | 0 B | getBusPosition 深夜空串（200，0 字节） |
| `fixtures/04/42_buspos_d1_empty.txt` | 0 B | getBusPosition direct=1 深夜空串 |
| `fixtures/04/43_linetime.txt` | 13 B | getLineTime → 00:00,00:00 |
| `fixtures/04/44_map_6001.html` | 96756 B | 百度地图页（BusRefreshAction!getBusList 返回 lon/lat/sxx/busCode） |
| `fixtures/04/45_sumcome.txt` | 22 B | SumComeTimeA → ({"Bus":"","Time":""}) |
| `fixtures/04/46_sumcome_cb.txt` | 26 B | SumComeTimeA 带 callback → test({...}) |
| `fixtures/05/linelist.html` | 45175 B | LineList?DomainId=1 线路列表（UTF-8，45KB） |
| `fixtures/05/lineresult_1.html` | 40658 B | LineResult?LineName=1&IsUp=True 线路详情（站行 cell-2/cell-4 为到站信息） |
| `fixtures/05/stationlist.html` | 7383 B | StationPoint/StationList?stationName= 站点查询结果 |
| `fixtures/05/home.html` | 4063 B | 休宁首页 |
| `fixtures/06/41_index.html` | 6753 B | 黟县静态壳 200（接口 302 内网） |
| `fixtures/07/40_linesearch.html` | 18394 B | 祁门镜像 BusLineLineSearch（接口族参考） |
| `fixtures/07/41_stationsearch.html` | 10452 B | 祁门镜像 BusLineStationSearch |
| `fixtures/08/40_linelist.html` | 9581 B | 城际线路列表（5 条） |
| `fixtures/08/41_buspos_d0_empty.txt` | 0 B | 城际 getBusPosition 深夜空串 |
| `fixtures/08/43_linetime.txt` | 13 B | 城际 getLineTime |
| `fixtures/08/44_map_6001.html` | 95278 B | 城际百度地图页（同 04 结构） |
| `fixtures/08/45_sumcome.txt` | 22 B | 城际 SumComeTimeA |

合计 2.09 MB。

## fixtures/live-2026-10-20/ —— 开发前实时复核（Lead 直连抓取）

| 文件 | 说明 |
|---|---|
| 01_login.json | 实时登录取 token 成功（53B） |
| 04_getbuslist_6001.txt | 恒宇实时车辆夜间返回 `[]`（2B，合法空数组） |
| 04_getbusposition_6001_d0.txt | getBusPosition 夜间 0 字节（空串=无车） |
| 04_getstation_901.html | 901 路实时运行图页（19KB，含 up_num/down_num 与 eval 解析逻辑） |
| 04_stationquery_page.html | 站点查询页（QueryStation 链接） |
| 04_querystation_qiyun.html | QueryStation 500 空页（证明站点查询不可用） |
| 08_*.html / 08_getbuslist_6001.txt | 城际同构样本 |
| 05_lineresult_2_down.html | 休宁 2 路下行详情（23KB） |
| _probe-report.txt | 抓取状态码/长度/首行摘要 |


## fixtures/07/ —— 07 祁门复活实测（2026-10-21，直连系统代理抓取）

| 文件 | 说明 |
|---|---|
| 00_menuleft.html | 触摸屏菜单页（3 个入口 code=000001A/B/C） |
| 10_linesearch.html | 线路查询页（含 `../TouchScreen/*` 接口调用与方向/站序渲染逻辑） |
| 20_GetLineInfoByLine_all.json | POST 空 lineName 全量线路：88 条 = 44 线 × 方向 1/2 |
| 30_gps_line1_d1.json | 线路 1 方向 1 的站点+实时：13 站，1 辆车（皖J90021 @ 综合大市场） |
| 31_gps_line1_d2.json | 同线路方向 2：0 辆车（`lineGpsList:"[]"`） |
| 40_GetStationName_kyzx.json | 站名联想：`["客运中心","客运中心站"]` |
| 50/51_mirror_* | 历史镜像 `wx.tlgjzgs.com` 页面（v2 时代的接口参考，现已非必需） |

## 白天「有车」样本（2026-10-21 11:10 抓取，用于字段断言）

| 文件 | 说明 |
|---|---|
| fixtures/01/60_linevehicle_daytime_d0.json | 01 1路 有车：`VehicleLicence:"皖J90001"`、`VehicleNo:"10797"`、当前站/上一站/DeviceId |
| fixtures/02/60_linecars_8001_d1.json | 02 1路 上行 有车：注意 `gpslat` 是经度、`gpslon` 是纬度（字段名反着写），`bugtag` 是车号 |
| fixtures/02/60_linecars_8001_d2.json | 02 1路 下行 有车（同结构） |
| fixtures/04/60_getbuslist_901_daytime.txt | 04 901 有车：`lon/lat/sxx/cos/Speed/busCode/passStation/cph` |
| fixtures/08/60_getbuslist_5001_daytime.txt | 08 5001 有车：同 04 结构 |
| fixtures/05/60_lineresult_1_daytime.html | 05 站行白天：`cell-2="1 辆车"`、`cell-4="DEMO001"` |
