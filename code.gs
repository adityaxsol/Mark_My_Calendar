/**
 * Setup in Apps Script:
 * 1. Go to Project Settings (gear icon) -> Script Properties.
 * 2. Supported properties:
 *    - FORWARDED_FROM, FORWARDED_FROM_2, etc.
 *    - SENDER_EMAIL_1, SENDER_EMAIL_2, etc.
 *    - JEV_API_KEY (Bearer key from api.beatapi.io / jevapi.io)
 */

// Gemini Models
const PRIMARY_MODEL = "gemini-3.6-flash"; 
const FALLBACK_MODEL = "gemini-3.6";

// Jev Pre-Filter Configuration
const JEV_CONFIG = {
  ENABLED: true,
  MODEL: "jev-1.13-free",
  ENDPOINT: "https://api.beatapi.io/v1/systemone",
  RELEVANCE_THRESHOLD: 0.55 // Minimum probability required to invoke Gemini
};

function checkEmailAndCreateEvent() {
  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();

  // Dynamically collect all forwarder and sender emails
  const forwardedList = Object.keys(allProps)
    .filter(key => key.startsWith('FORWARDED_FROM'))
    .map(key => allProps[key].trim())
    .filter(Boolean);

  const senderList = Object.keys(allProps)
    .filter(key => key.startsWith('SENDER_EMAIL'))
    .map(key => allProps[key].trim())
    .filter(Boolean);

  if (forwardedList.length === 0 || senderList.length === 0) {
    Logger.log("Error: Missing FORWARDED_FROM or SENDER_EMAIL in Script Properties.");
    return;
  }

  const targetSubjects = ["CBR-C", "SMA", "COS-B", "SRO-B", "QLM"];

  // Build Gmail search query
  const fromClause = forwardedList.length > 1 
    ? `from:(${forwardedList.join(" OR ")})` 
    : `from:${forwardedList[0]}`;

  const senderClause = senderList.length > 1 
    ? `(${senderList.map(s => `"${s}"`).join(" OR ")})` 
    : `"${senderList[0]}"`;

  const searchQuery = `${fromClause} ${senderClause} newer_than:2d`;
  Logger.log(`Running search query: ${searchQuery}`);

  const threads = GmailApp.search(searchQuery);
  Logger.log(`Processing ${threads.length} forwarded threads.`);

  threads.forEach(thread => {
    const allMessages = thread.getMessages();
    const msg = allMessages[allMessages.length - 1];
    
    const msgId = msg.getId();
    if (props.getProperty(msgId)) {
      Logger.log(`Skipping already processed message: ${msgId}`);
      return;
    }

    const subject = msg.getSubject();
    const rawBody = msg.getBody();
    
    // --- STAGE 1: JEV PRE-FILTER GATE ---
    // Extract a lightweight preview text to evaluate without sending heavy HTML to Gemini
    const textPreview = extractPlainTextPreview(rawBody, 1200);
    const isRelevant = checkEmailRelevanceWithJev(subject, textPreview, targetSubjects);
    
    if (!isRelevant) {
      Logger.log(`[Jev Gate] Dropped irrelevant email: "${subject}". Gemini call skipped.`);
      // Mark as processed so subsequent runs within the 2-day window do not re-check it
      props.setProperty(msgId, "skipped_by_jev");
      return;
    }

    // --- STAGE 2: GEMINI DETAILED PARSING ---
    const cleanHtml = sanitizeHtml(rawBody);
    Logger.log(`[Jev Passed] Analyzing schedule with Gemini: "${subject}"`);
    const events = parseEventsWithOAuth(subject, cleanHtml, targetSubjects);
    
    if (events && Array.isArray(events) && events.length > 0) {
      events.forEach(ev => {
        try {
          const startTime = new Date(ev.isoStartDateTime);
          const endTime = new Date(startTime.getTime() + 90 * 60 * 1000);

          CalendarApp.getDefaultCalendar().createEvent(
            ev.title,
            startTime,
            endTime,
            { 
              description: `Sources: ${senderList.join(', ')}\n\nReference: ${ev.matchedSegment || ''}` 
            }
          );
          Logger.log(`✓ Event created: ${ev.title} at ${ev.isoStartDateTime}`);
        } catch(e) { 
          Logger.log(`Calendar Error for "${ev.title}": ${e.message}`); 
        }
      });
      props.setProperty(msgId, "done");
    } else {
      Logger.log(`No relevant classes extracted for thread: ${subject}`);
      props.setProperty(msgId, "no_events");
    }

    Utilities.sleep(2000);
  });
}

/**
 * Evaluates whether an email contains class schedule updates for target subjects
 * using Jev's bounded 'noul' probability calculation.
 */
function checkEmailRelevanceWithJev(subject, snippet, targets) {
  const apiKey = PropertiesService.getScriptProperties().getProperty("JEV_API_KEY");
  if (!JEV_CONFIG.ENABLED || !apiKey) {
    Logger.log("Jev pre-filter inactive (disabled or JEV_API_KEY missing). Failing open to Gemini.");
    return true; // Fail-open: run Gemini if Jev is not set up
  }

  const payload = {
    model: JEV_CONFIG.MODEL,
    state: `Email Subject: ${subject}\n\nEmail Text Preview:\n${snippet}`,
    questions: {
      is_target_schedule_update: {
        type: "noul",
        instructions: `Determine if this email contains schedule details, class timings, cancellations, or room updates for any of these specific courses: ${(targets || []).join(", ")}.`,
        criteria: {
          true: "Contains timetable tables, slot allocations, reschedulings, or class updates for at least one of the target courses.",
          false: "General notices, administrative announcements, hostel/mess/event circulars, or timetables exclusively for unrelated courses."
        }
      }
    }
  };

  try {
    const response = UrlFetchApp.fetch(JEV_CONFIG.ENDPOINT, {
      method: "post",
      contentType: "application/json",
      headers: { "Authorization": `Bearer ${apiKey}` },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });

    const statusCode = response.getResponseCode();
    if (statusCode === 200) {
      const data = JSON.parse(response.getContentText());
      const prob = data.answers?.is_target_schedule_update?.noul ?? 
                   data.answers?.is_target_schedule_update?.probability ?? 0;
      
      Logger.log(`Jev relevance confidence: ${(prob * 100).toFixed(1)}% (Threshold: ${JEV_CONFIG.RELEVANCE_THRESHOLD * 100}%)`);
      return prob >= JEV_CONFIG.RELEVANCE_THRESHOLD;
    } else {
      Logger.log(`Jev API returned HTTP ${statusCode}: ${response.getContentText().substring(0, 150)}. Failing open.`);
      return true; // Fail-open on rate-limit or temporary outage
    }
  } catch (err) {
    Logger.log(`Jev request exception: ${err.message}. Failing open.`);
    return true; // Fail-open on network failure
  }
}

function parseEventsWithOAuth(subject, cleanBody, targets) {
  const prompt = `Analyze the provided HTML schedule and extract class events ONLY for: ${targets.join(", ")}.

Rules:
1. Ignore any subjects or sections not explicitly in this list.
2. Resolve dates and times from the table structure.
3. If no specific time is provided, default to 10:00 AM.
4. Output MUST strictly be a valid JSON array adhering to this schema:
   [
     {
       "title": "Course Name / Section",
       "isoStartDateTime": "YYYY-MM-DDTHH:MM:SS",
       "matchedSegment": "Snippet from the table"
     }
   ]`;

  const modelsToTry = [PRIMARY_MODEL, FALLBACK_MODEL];

  const payload = {
    contents: [{ 
      parts: [{ 
        text: `${prompt}\n\nEmail Subject: ${subject}\n\nEmail HTML Table Content:\n${cleanBody}` 
      }] 
    }],
    generationConfig: {
      responseMimeType: "application/json"
    }
  };

  for (const model of modelsToTry) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    let delayMs = 1500;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = UrlFetchApp.fetch(url, {
        method: "post",
        contentType: "application/json",
        muteHttpExceptions: true,
        headers: { "Authorization": `Bearer ${ScriptApp.getOAuthToken()}` },
        payload: JSON.stringify(payload)
      });

      const statusCode = response.getResponseCode();
      const responseText = response.getContentText();

      if (statusCode === 200) {
        try {
          const json = JSON.parse(responseText);
          const rawContent = json.candidates?.[0]?.content?.parts?.[0]?.text;
          return JSON.parse(rawContent);
        } catch (parseErr) {
          Logger.log(`JSON Parsing Error: ${parseErr.message}`);
          return null;
        }
      }

      if ((statusCode === 503 || statusCode === 429) && attempt < 2) {
        Logger.log(`Model ${model} returned HTTP ${statusCode}. Retrying in ${delayMs / 1000}s...`);
        Utilities.sleep(delayMs);
        delayMs *= 2;
        continue;
      }

      Logger.log(`Model "${model}" failed with status ${statusCode}: ${responseText}`);
      break; // Move to fallback model
    }
  }

  Logger.log("All model attempts failed.");
  return null;
}

/**
 * Extracts a compact, plain-text preview from email HTML for fast Jev evaluation.
 */
function extractPlainTextPreview(html, charLimit) {
  if (!html) return "";
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .substring(0, charLimit);
}

/**
 * Strips bloat CSS/scripts/styles while retaining timetable HTML structure
 */
function sanitizeHtml(html) {
  if (!html) return "";
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/data:image\/[a-zA-Z]+;base64,[^"'\s)]+/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s(style|class|id|width|height|color|bgcolor|border|cellspacing|cellpadding)="[^"]*"/gi, "")
    .replace(/<(?!\/?(table|tr|td|th|tbody|thead|p|div|br|b|strong|span)\b)[^>]+>/gi, "")
    .replace(/\n\s*\n/g, "\n")
    .trim();
}

/**
 * Run this diagnostic function to verify exact supported model identifiers
 */
function listAvailableModels() {
  const response = UrlFetchApp.fetch(
    "https://generativelanguage.googleapis.com/v1beta/models",
    {
      method: "get",
      muteHttpExceptions: true,
      headers: { "Authorization": `Bearer ${ScriptApp.getOAuthToken()}` }
    }
  );

  const statusCode = response.getResponseCode();
  if (statusCode !== 200) {
    Logger.log(`Failed to list models [HTTP ${statusCode}]: ${response.getContentText()}`);
    return;
  }

  const data = JSON.parse(response.getContentText());
  if (data.models) {
    const supported = data.models
      .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes("generateContent"))
      .map(m => m.name.replace("models/", ""));
    Logger.log("Active models you can plug into PRIMARY_MODEL:\n" + supported.join("\n"));
  }
}
