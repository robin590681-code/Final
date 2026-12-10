# 台科大智能午餐導航員（NTUST Smart Lunch Cloud）— 期末報告專案

以 **Flask + Flask-SQLAlchemy + SQLite** 實作的台科大第一、第三學餐午餐導航與店家即時管理系統，所有價格皆採用 **校內優惠價**，並將原本前端原型升級為真正的後端資料庫持久化架構。

## 專案結構

- `app.py`：Flask 主程式、SQLite 資料模型（`AppSetting`、`Store`、`Dish`、`Order`、`Favorite`、`Review`）與 RESTful API
- `seed_data.py`：18 間學餐店家與 392 道品項初始資料（含第三學餐新增獨立店家「小韓家」、更新「京都日式料理」與「天津蔥抓餅」實拍菜單）
- `templates/index.html`：學生端／店家端隔離入口與單頁式操作介面
- `static/styles.css`：響應式樣式表
- `static/app.js`：串接 `/api/*` 端點與跨分頁即時同步邏輯
- `test_app.py`：`unittest` 整合測試
- `start_final_report.bat`：Windows 一鍵啟動腳本

## 啟動方式

```powershell
cd d:\Cloud-115\flask_db\final_report
python app.py
```

啟動後開啟瀏覽器前往 <http://127.0.0.1:5000> 即可使用（首次啟動會自動建立 `instance/smart_lunch.db` 並寫入初始資料）。

## 執行測試

```powershell
cd d:\Cloud-115\flask_db\final_report
python -m unittest test_app.py -v
```

## 測試帳密

- **學生端**：任一符合台科大學號格式（如 `B11404129`、`M11415003`）
- **店家端**：`vendor01`–`vendor18`（密碼對應 `ntust01`–`ntust18`），其中 `vendor18` / `ntust18` 為第三學餐新增的「小韓家」
