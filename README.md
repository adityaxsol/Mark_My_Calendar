# 📅 Gemini Schedule Sync (GSS)

> **Automated Class Schedule & Timetable Parser for Gmail and Google Calendar powered by Google Gemini AI and Google Apps Script.**

---

## 📌 Executive Summary

**Gemini Schedule Sync** is an intelligent, serverless automation tool engineered within **Google Apps Script (GAS)**. It monitors incoming Gmail messages for academic timetables, class reschedule notices, and routine updates often distributed as unstructured or nested HTML tables. 

By leveraging the **Google Gemini API** (`generateContent` with structured JSON output), the script extracts exact course names, sectional assignments, dates, and times, automatically synchronizing them into **Google Calendar** while strictly avoiding duplicate calendar entries.

---

## 🚀 Key Features

- **Automated Gmail Ingestion**: Monitors incoming forwarded or direct emails matching customizable sender criteria over a rolling 48-hour window (`newer_than:2d`).
- **Dynamic Multi-Sender Filtering**: Supports multiple forwarders (`FORWARDED_FROM_x`) and original announcement senders (`SENDER_EMAIL_x`) dynamically loaded via Script Properties.
- **Intelligent HTML Sanitization**: Strips bloated CSS, scripts, images, tracking attributes, and styling wrappers while preserving essential HTML table structures (`<table>`, `<tr>`, `<td>`, `<th>`), dramatically reducing token consumption and LLM processing latency.
- **Target Subject Filtering**: Restricts calendar synchronization strictly to enrolled subjects/sections (e.g., `CBR-C`, `SMA`, `COS-B`, `SRO-B`, `QLM`), filtering out irrelevant timetable noise.
- **Gemini Structured JSON Extraction**: Uses Gemini models (with response schema enforcement) to parse dates, times, courses, and reference snippets into an ISO-compliant format (`YYYY-MM-DDTHH:MM:SS`).
- **Resilient Model Fallback & Retry Logic**: Features dual-model redundancy (`PRIMARY_MODEL` $\rightarrow$ `FALLBACK_MODEL`) coupled with exponential backoff to handle HTTP `429` (rate limits) and `503` (service temporary unavailability).
- **Native Workspace OAuth**: Authenticates directly against the Gemini REST endpoint using the active script runner's OAuth token (`ScriptApp.getOAuthToken()`), avoiding exposed or hard-coded API keys.
- **Deduplication Engine**: Uses Google Apps Script's `PropertiesService` cache to flag processed message IDs, ensuring events are never scheduled twice.
- **Rich Calendar Event Formatting**: Configures 90-minute class blocks on the user's primary calendar, populating event descriptions with source senders and extracted table snippets for complete transparency.
- **Self-Service Model Diagnostics**: Includes an onboard introspection utility (`listAvailableModels()`) to verify active Gemini models supporting `generateContent`.

---

## 🏗️ Architectural Workflow

```
┌─────────────────────────────────────────────────────────────┐
│                       Gmail Inbox                           │
│  Emails matching: from:(...) (sender1 OR sender2)           │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│             checkEmailAndCreateEvent()                      │
│  - Inspects message ID against PropertiesService            │
│  - Prevents duplicate processing                            │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                    sanitizeHtml()                           │
│  - Strips <style>, <script>, base64 images, attributes      │
│  - Retains: <table>, <tr>, <td>, <p>, <span>                │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│               parseEventsWithOAuth()                        │
│  - Sends payload to Gemini REST API                         │
│  - Primary: gemini-3.6-flash | Fallback: gemini-3.6         │
│  - Strict JSON array enforcement                            │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                   Google Calendar API                       │
│  - Parses ISO 8601 start time                               │
│  - Sets 90-minute default duration                          │
│  - Populates source & contextual snippet                    │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 Mark as Processed (Done)                    │
│  - Saves msgId in PropertiesService                         │
└─────────────────────────────────────────────────────────────┘
```

---

## 🛠️ Prerequisites

1. A **Google Account** (Personal, Google Workspace, or University-issued).
2. Access to [Google Apps Script](https://script.google.com/).
3. A **Google Cloud Project** associated with the script (or an active Google Cloud Project with the **Generative Language API** enabled).
4. Configured OAuth consent scopes for Gmail, Google Calendar, and External URL Fetch requests.

---

## ⚙️ Step-by-Step Installation & Setup

### 1. Create a New Apps Script Project
1. Navigate to [script.google.com](https://script.google.com/).
2. Click **New Project** and name it `Gemini Schedule Sync`.
3. Replace the contents of `Code.gs` with the project script.

### 2. Configure `appsscript.json` (OAuth Scopes)
To ensure the script can read Gmail, write to Calendar, and communicate with the Generative Language API via `ScriptApp.getOAuthToken()`, edit the project manifest:

1. In the Apps Script editor, click **Project Settings** (gear icon ⚙️) in the left panel.
2. Check the box: **Show "appsscript.json" manifest file in editor**.
3. Return to the editor (`< >` icon) and open `appsscript.json`.
4. Add the required OAuth scopes:

```json
{
  "timeZone": "Etc/GMT",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "oauthScopes": [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/calendar",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/generative-language"
  ]
}
```

> **Note**: If your organization manages Google Cloud Projects centrally, link your GCP Project under **Project Settings $\rightarrow$ Google Cloud Platform (GCP) Project** and enable the **Generative Language API**.

---

### 3. Configure Script Properties

The script dynamically discovers all properties starting with `FORWARDED_FROM` and `SENDER_EMAIL`. This eliminates hardcoded personal email addresses in the codebase.

1. Go to **Project Settings** (gear icon ⚙️) $\rightarrow$ **Script Properties**.
2. Click **Add script property** for each email address you want to monitor:

| Property Key | Example Value | Description |
| :--- | :--- | :--- |
| `FORWARDED_FROM` | `cr_representative@university.edu` | Email address forwarding the timetable |
| `FORWARDED_FROM_2` | `batch_announcements@dept.org` | Secondary forwarder / relay list *(Optional)* |
| `SENDER_EMAIL_1` | `dean_academics@university.edu` | Original faculty/admin sender |
| `SENDER_EMAIL_2` | `timetable_coordinator@university.edu` | Department scheduler *(Optional)* |

---

### 4. Adjust Script Constants

In `Code.gs`, verify or customize the target subjects and models:

```javascript
// Model identifiers
const PRIMARY_MODEL = "gemini-3.6-flash"; 
const FALLBACK_MODEL = "gemini-3.6";

// Inside checkEmailAndCreateEvent():
// Target subjects/sections to parse
const targetSubjects = ["CBR-C", "SMA", "COS-B", "SRO-B", "QLM"];
```

---

## 🔍 Function Reference

### `checkEmailAndCreateEvent()`
- **Role**: Primary orchestrator and entry point.
- **Workflow**:
  1. Retrieves dynamic sender/forwarder lists from `PropertiesService`.
  2. Constructs an optimized Gmail search query: `from:(...) (...) newer_than:2d`.
  3. Skips any email messages whose unique `messageId` already exists in persistent properties.
  4. Sanitizes raw HTML body and forwards it to the Gemini extraction pipeline.
  5. Schedules Calendar events with a 90-minute window and records execution status.

### `parseEventsWithOAuth(subject, cleanBody, targets)`
- **Role**: Interfaces with the Gemini REST API.
- **Features**:
  - Enforces strict JSON response syntax (`responseMimeType: "application/json"`).
  - Iterates across `PRIMARY_MODEL` and `FALLBACK_MODEL`.
  - Implements an exponential backoff loop for HTTP `429` (Rate Limit) and HTTP `503` (Service Unavailable).
  - Resolves dates, times, course identifiers, and context snippets.

### `sanitizeHtml(html)`
- **Role**: Token-optimization filter.
- **Functionality**:
  - Strips `<style>`, `<script>`, base64-encoded inline images, and comments.
  - Removes styling and layout bloat: `class`, `id`, `style`, `bgcolor`, `cellpadding`, etc.
  - Retains critical structural tags: `<table>`, `<tr>`, `<td>`, `<th>`, `<tbody>`, `<thead>`, `<p>`, `<div>`, `<span>`.

### `listAvailableModels()`
- **Role**: Diagnostic / Verification utility.
- **Usage**:
  - Run manually from the Apps Script function dropdown.
  - Queries `https://generativelanguage.googleapis.com/v1beta/models` with the active OAuth token.
  - Logs all models supporting `generateContent` directly into the Execution Log.

---

## ⏰ Automating with Time-Driven Triggers

To make this solution completely autonomous:

1. In the Apps Script editor, click **Triggers** (alarm clock icon ⏰) in the left sidebar.
2. Click **Add Trigger** (bottom right).
3. Configure the trigger settings:
   - **Choose which function to run**: `checkEmailAndCreateEvent`
   - **Choose which deployment should run**: `Head`
   - **Select event source**: `Time-driven`
   - **Select type of time based trigger**: `Hour timer`
   - **Select hour interval**: `Every hour` (or `Every 2 hours` depending on your notification frequency)
4. Click **Save**. Grant necessary Google authorization permissions when prompted.

---

## 🧪 Testing & Verification

1. **Test Available Models**:
   - Select `listAvailableModels` from the toolbar dropdown and click **Run**.
   - Review **Execution Log** (`Ctrl + Enter` or `Cmd + Enter`) to confirm available models.
2. **Dry Run with Past Emails**:
   - Temporarily adjust `newer_than:2d` to `newer_than:7d` in `checkEmailAndCreateEvent()`.
   - Select `checkEmailAndCreateEvent` and click **Run**.
   - Inspect the logs for query output, sanitization details, Gemini response parsing, and calendar event creation.
   - Open [Google Calendar](https://calendar.google.com/) to confirm event accuracy.

---

## 🔒 Security & Privacy Advantages

- **Zero Hardcoded Secrets**: Uses `PropertiesService` and Google's built-in OAuth (`ScriptApp.getOAuthToken()`). No raw Gemini API keys are committed to source control.
- **Token Efficiency & Privacy**: Strip non-text artifacts, scripts, and embedded tracking images before data leaves Google Apps Script.
- **Scoped Permissions**: The script operates solely within the permissions defined in your manifest and only accesses messages matching the strict search filter.

---

## 📋 Schema Specification

The Gemini prompt enforces the following strict JSON schema:

```json
[
  {
    "title": "CBR-C Class",
    "isoStartDateTime": "2026-09-15T10:00:00",
    "matchedSegment": "Room 402 | Section CBR-C | Prof. Smith"
  }
]
```

### Fallback Rules Implemented in LLM Prompt:
- Only matching subjects listed in `targets` are captured; all other department schedules are discarded.
- If a specific start hour is missing from the table, the prompt instructs the model to default to `10:00 AM`.

---

## 🤝 Customization & Extensions

| Requirement | Implementation |
| :--- | :--- |
| **Change Class Duration** | Modify line `const endTime = new Date(startTime.getTime() + 90 * 60 * 1000);` (e.g., change `90` to `60` or `120`). |
| **Target Secondary Calendar** | Replace `CalendarApp.getDefaultCalendar()` with `CalendarApp.getCalendarById("CALENDAR_ID@group.calendar.google.com")`. |
| **Clear Processing Cache** | Run `PropertiesService.getScriptProperties().deleteAllProperties()` (Note: re-add your `FORWARDED_FROM` and `SENDER_EMAIL` keys). |
| **Add Reminders/Notifications** | Chain `.addPopupReminder(15)` or `.addEmailReminder(60)` to `CalendarApp.createEvent()`. |

---

## 📄 License
This project is released under the [MIT License](LICENSE). Feel free to adapt and extend for your institution or organization.
