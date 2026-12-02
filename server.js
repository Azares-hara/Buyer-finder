
const fs = require("fs");
const PITCHES_FILE = "./pitches.json";

const UNSUB_FILE = "./unsubscribed.txt";

function loadUnsubscribed() {
  if (!fs.existsSync(UNSUB_FILE)) {
    return new Set();
  }

  return new Set(
    fs
      .readFileSync(UNSUB_FILE, "utf8")
      .split("\n")
      .map(email => email.trim().toLowerCase())
      .filter(Boolean)
  );
}

function isUnsubscribed(email) {
  return loadUnsubscribed().has(email.toLowerCase());
}

function loadPitches() {
  try {
    return JSON.parse(fs.readFileSync(PITCHES_FILE, "utf8"));
  } catch {
    return [];
  }
}



function savePitch(pitch) {
  console.log("Saving pitch:", pitch);

  const pitches = loadPitches();
  pitches.unshift(pitch);

  fs.writeFileSync(
    PITCHES_FILE,
    JSON.stringify(pitches, null, 2)
  );

  console.log("Total pitches:", pitches.length);
}

require("dotenv").config();
const express = require("express");
const path = require("path");
const { Resend } = require("resend");

const app = express();
const resend = new Resend(process.env.RESEND_API_KEY);

//unsubscribe
app.post("/unsubscribe", express.urlencoded({ extended: false }), (req, res) => {
  const email = (req.body.List_Unsubscribe || "")
    .replace(/^mailto:/, "")
    .trim()
    .toLowerCase();

  if (email) {
    fs.appendFileSync(UNSUB_FILE, email + "\n");
  }

  res.status(200).send("Unsubscribed");
});



//Browser fallback
app.get("/unsubscribe", (req, res) => {
  const email = (req.query.email || "")
    .trim()
    .toLowerCase();

  if (email) {
    fs.appendFileSync(UNSUB_FILE, email + "\n");
  }

  res.send("You've been unsubscribed. Sorry to see you go!");
});

let events = [];
let replies = [];
const DAILY_SEND_LIMIT = Number(process.env.DAILY_SEND_LIMIT || 75);
const PITCH_SUBJECT = "Handcrafted Décor & Sound-Healing Products";

function sentToday() {
  const today = new Date().toISOString().slice(0, 10);
  return loadPitches().filter((p) => (p.sentAt || "").slice(0, 10) === today).length;
}

function dailyLimitRemaining() {
  return Math.max(0, DAILY_SEND_LIMIT - sentToday());
}

app.use(express.json());

const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 587,
  secure: false,
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 15000,
});
transporter.verify((error, success) => {
  if (error) {
    console.error("SMTP Verify Error:", error);
  } else {
    console.log("SMTP Ready");
  }
});
console.log("GMAIL_USER:", process.env.GMAIL_USER);
console.log("HAS_PASSWORD:", !!process.env.GMAIL_APP_PASSWORD);

//innbound email webhook
app.post("/api/inbound-email", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const event = resend.webhooks.verify({
      payload: req.body.toString("utf8"),
      headers: {
        id: req.headers["svix-id"],
        timestamp: req.headers["svix-timestamp"],
        signature: req.headers["svix-signature"],
      },
      secret: process.env.RESEND_WEBHOOK_SECRET,
    });

    if (event.type !== "email.received") {
      return res.sendStatus(200);
    }

    let email;
    try {
      const { data, error } = await resend.emails.receiving.get(event.data.email_id);
      if (error) throw new Error(error.message);
      email = data;
    } catch (err) {
      console.error("Failed to fetch email body:", err);
      return res.sendStatus(200);
    }

    const attachments = [];
    if (event.data.attachments?.length) {
      try {
        const { data: attList } = await resend.emails.receiving.attachments.list({
          emailId: event.data.email_id,
        });
        for (const att of attList?.data || []) {
          try {
            const r = await fetch(att.download_url);
            const buf = Buffer.from(await r.arrayBuffer());
            attachments.push({ filename: att.filename, content: buf.toString("base64") });
          } catch (err) {
            console.error("Attachment fetch failed:", att.filename, err);
          }
        }
      } catch (err) {
        console.error("Attachment list failed:", err);
      }
    }

    try {
      await transporter.sendMail({
        from: process.env.GMAIL_USER,
        to: process.env.GMAIL_USER,
        cc: process.env.SENDER_EMAIL,
        subject: `Fwd: ${event.data.subject}`,
        text: `From: ${event.data.from}\nTo: ${event.data.to}\n\n${email.text || "(no text body)"}`,
        html: email.html || undefined,
      });
    } catch (err) {
      console.error("Forwarding failed:", err);
    }

    events.push({ type: "forwarded", from: event.data.from, subject: event.data.subject, at: new Date().toISOString() });
    replies.unshift({
      from: event.data.from,
      to: event.data.to,
      subject: event.data.subject,
      text: email.text,
      html: email.html,
      date: event.created_at || new Date().toISOString(),
      messageId: event.data.message_id,
    });

    res.sendStatus(200);
  } catch (err) {
    console.error("Inbound webhook verification error:", err);
    res.sendStatus(200);
  }
});

//replies endpoint
app.get("/api/replies", (req, res) => {
  if (req.headers["x-dashboard-token"] !== process.env.DASHBOARD_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  res.json(replies);
});

//Pitch count endpoint
app.get("/api/pitches-count", (req, res) => {
  const pitches = loadPitches();
  const today = new Date().toISOString().slice(0, 10);

  const todayCount = pitches.filter(
    p => (p.sentAt || "").slice(0, 10) === today
  ).length;

  res.json({
    today: todayCount,
    allTime: pitches.length,
    remaining: dailyLimitRemaining()
  });
});

//frontend
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});
app.use(express.static(__dirname));

//Cities by state
const citiesByState = {
  Alabama: ["Birmingham", "Montgomery", "Mobile", "Huntsville", "Tuscaloosa"],
  Alaska: ["Anchorage", "Fairbanks", "Juneau", "Sitka", "Ketchikan"],
  Arizona: ["Phoenix", "Tucson", "Mesa", "Chandler", "Scottsdale"],
  California: ["Adelanto", "Agoura Hills", "Alameda", "Alamo", "Albany", "Alhambra", "Aliso Viejo", "Alondra Park", "Alpine", "Alta Sierra", "Altadena", "Alum Rock", "American Canyon", "Anaheim", "Anderson", "Antioch", "Apple Valley", "Aptos", "Arcadia", "Arcata", "Arden-Arcade", "Arroyo Grande", "Artesia", "Arvin", "Ashland", "Atascadero", "Atherton", "Atwater", "Auburn", "August", "Avenal", "Avocado Heights", "Azusa", "Bakersfield", "Baldwin Park", "Banning", "Barstow", "Bay Point", "Baywood-Los Osos", "Beaumont", "Bell", "Bell Gardens", "Bellflower", "Belmont", "Benicia", "Berkeley", "Bermuda Dunes", "Beverly Hills", "Blackhawk-Camino Tassajara", "Bloomington", "Blythe", "Bonadelle Ranchos-Madera Ranchos", "Bonita", "Bostonia", "Boyes Hot Springs", "Brawley", "Brea", "Brentwood", "Buena Park", "Burbank", "Burlingame", "Calabasas", "Calexico", "California City", "Calimesa", "Calipatria", "Camarillo", "Cambria", "Cameron Park", "Camp Pendleton North", "Camp Pendleton South", "Campbell", "Canyon Lake", "Capitola", "Carlsbad", "Carmichael", "Carpinteria", "Carson", "Casa de Oro-Mount Helix", "Castro Valley", "Castroville", "Cathedral City", "Ceres", "Cerritos", "Charter Oak", "Cherryland", "Chico", "Chino", "Chino Hills", "Chowchilla", "Chula Vista", "Citrus", "Citrus Heights", "Claremont", "Clayton", "Clearlake", "Cloverdale", "Clovis", "Coachella", "Coalinga", "Colton", "Commerce", "Compton", "Concord", "Corcoran", "Corning", "Corona", "Coronado", "Corte Madera", "Costa Mesa", "Cotati", "Coto de Caza", "Country Club", "Covina", "Crestline", "Cudahy", "Culver City", "Cupertino", "Cypress", "Daly City", "Dana Point", "Danville", "Davis", "Del Aire", "Delano", "Delhi", "Desert Hot Springs", "Diamond Bar", "Dinuba", "Discovery Bay", "Dixon", "Downey", "Duarte", "Dublin", "Earlimart", "East Compton", "East Foothills", "East Hemet", "East La Mirada", "East Los Angeles", "East Palo Alto", "East Pasadena", "East Porterville", "East San Gabriel", "El Cajon", "El Centro", "El Cerrito", "El Dorado Hills", "El Monte", "El Paso de Robles", "El Rio", "El Segundo", "El Sobrante", "Elk Grove", "Emeryville", "Encinitas", "Escondido", "Eureka", "Exeter", "Fair Oaks", "Fairfax", "Fairfield", "Fairview", "Fallbrook", "Farmersville", "Fillmore", "Florence-Graham", "Florin", "Folsom", "Fontana", "Foothill Farms", "Foothill Ranch", "Fort Bragg", "Fortuna", "Foster City", "Fountain Valley", "Fremont", "Fresno", "Fullerton", "Galt", "Garden Acres", "Garden Grove", "Gardena", "Gilroy", "Glen Avon", "Glendale", "Glendora", "Gold River", "Golden Hills", "Goleta", "Gonzales", "Grand Terrace", "Granite Bay", "Grass Valley", "Greenfield", "Grover Beach", "Hacienda Heights", "Half Moon Bay", "Hanford", "Hawaiian Gardens", "Hawthorne", "Hayward", "Healdsburg", "Hemet", "Hercules", "Hermosa Beach", "Hesperia", "Highland", "Hillsborough", "Hollister", "Home Gardens", "Huntington Beach", "Huntington Park", "Huron", "Imperial", "Imperial Beach", "Indio", "Inglewood", "Interlaken", "Ione", "Irvine", "Isla Vista", "Kentfield", "Kerman", "King City", "Kingsburg", "La Canada Flintridge", "La Crescenta-Montrose", "La Habra", "La Mesa", "La Mirada", "La Palma", "La Presa", "La Puente", "La Quinta", "La Riviera", "La Verne", "Ladera Heights", "Lafayette", "Laguna", "Laguna Beach", "Laguna Hills", "Laguna Niguel", "Laguna West-Lakeside", "Laguna Woods", "Lake Arrowhead", "Lake Elsinore", "Lake Forest", "Lake Los Angeles", "Lakeside", "Lakewood", "Lamont", "Lancaster", "Larkfield-Wikiup", "Larkspur", "Lathrop", "Lawndale", "Lemon Grove", "Lemoore", "Lennox", "Lincoln", "Linda", "Lindsay", "Live Oak", "Livermore", "Livingston", "Lodi", "Loma Linda", "Lomita", "Lompoc", "Long Beach", "Loomis", "Los Alamitos", "Los Altos", "Los Altos Hills", "Los Angeles", "Los Banos", "Los Gatos", "Lucas Valley-Marinwood", "Lynwood", "Madera", "Madera Acres", "Magalia", "Malibu", "Mammoth Lakes", "Manhattan Beach", "Manteca", "Marina", "Marina del Rey", "Martinez", "Marysville", "Maywood", "McFarland", "McKinleyville", "Mendota", "Menlo Park", "Mentone", "Merced", "Mill Valley", "Millbrae", "Milpitas", "Mira Loma", "Mira Monte", "Mission Viejo", "Modesto", "Monrovia", "Montclair", "Montebello", "Montecito", "Monterey", "Monterey Park", "Moorpark", "Moraga", "Moreno Valley", "Morgan Hill", "Morro Bay", "Mountain View", "Murrieta", "Muscoy", "Napa", "National City", "Newark", "Newman", "Newport Beach", "Nipomo", "Norco", "North Auburn", "North Fair Oaks", "North Highlands", "Norwalk", "Novato", "Oakdale", "Oakland", "Oakley", "Oceano", "Oceanside", "Oildale", "Ojai", "Olivehurst", "Ontario", "Opal Cliffs", "Orange", "Orange Cove", "Orangevale", "Orcutt", "Orinda", "Orland", "Orosi", "Oroville", "Oroville East", "Oxnard", "Pacific Grove", "Pacifica", "Palm Desert", "Palm Springs", "Palmdale", "Palo Alto", "Palos Verdes Estates", "Paradise", "Paramount", "Parkway-South Sacramento", "Parlier", "Pasadena", "Patterson", "Pedley", "Perris", "Petaluma", "Pico Rivera", "Piedmont", "Pinole", "Pismo Beach", "Pittsburg", "Placentia", "Placerville", "Pleasant Hill", "Pleasanton", "Pomona", "Port Hueneme", "Porterville", "Portola Hills", "Poway", "Prunedale", "Quartz Hill", "Ramona", "Rancho Cordova", "Rancho Cucamonga", "Rancho Mirage", "Rancho Palos Verdes", "Rancho San Diego", "Rancho Santa Margarita", "Red Bluff", "Redding", "Redlands", "Redondo Beach", "Redwood City", "Reedley", "Rialto", "Richmond", "Ridgecrest", "Rio del Mar", "Rio Linda", "Ripon", "Riverbank", "Riverside", "Rocklin", "Rodeo", "Rohnert Park", "Rolling Hills Estates", "Rosamond", "Rosedale", "Roseland", "Rosemead", "Rosemont", "Roseville", "Rossmoor", "Rowland Heights", "Rubidoux", "Sacramento", "Salida", "Salinas", "San Anselmo", "San Bernardino", "San Bruno", "San Buenaventura", "San Carlos", "San Clemente", "San Diego", "San Diego Country Estates", "San Dimas", "San Fernando", "San Francisco", "San Gabriel", "San Jacinto", "San Jose", "San Juan Capistrano", "San Leandro", "San Lorenzo", "San Luis Obispo", "San Marcos", "San Marino", "San Mateo", "San Pablo", "San Rafael", "San Ramon", "Sanger", "Santa Ana", "Santa Barbara", "Santa Clara", "Santa Clarita", "Santa Cruz", "Santa Fe Springs", "Santa Maria", "Santa Monica", "Santa Paula", "Santa Rosa", "Santee", "Saratoga", "Sausalito", "Scotts Valley", "Seal Beach", "Seaside", "Sebastopol", "Selma", "Shafter", "Shasta Lake", "Sierra Madre", "Signal Hill", "Simi Valley", "Solana Beach", "Soledad", "Sonoma", "South El Monte", "South Gate", "South Lake Tahoe", "South Oroville", "South Pasadena", "South San Francisco", "South San Gabriel", "South San Jose Hills", "South Whittier", "South Yuba City", "Spring Valley", "Stanford", "Stanton", "Stockton", "Suisun City", "Sun City", "Sunnyvale", "Susanville", "Taft", "Tamalpais-Homestead Valley", "Tehachapi", "Temecula", "Temple City", "Thermalito", "Thousand Oaks", "Tiburon", "Torrance", "Tracy", "Truckee", "Tulare", "Turlock", "Tustin", "Tustin Foothills", "Twentynine Palms", "Twentynine Palms Base", "Ukiah", "Union City", "Upland", "Vacaville", "Valinda", "Valle Vista", "Vallejo", "Valley Center", "Vandenberg AFB", "Victorville", "View Park-Windsor Hills", "Vincent", "Vineyard", "Visalia", "Vista", "Walnut", "Walnut Creek", "Walnut Park", "Wasco", "Waterford", "Watsonville", "West Athens", "West Carson", "West Covina", "West Hollywood", "West Modesto", "West Puente Valley", "West Sacramento", "West Whittier-Los Nietos", "Westlake Village", "Westminster", "Westmont", "Whittier", "Wildomar", "Willowbrook", "Willows", "Windsor", "Winter Gardens", "Winters", "Winton", "Woodcrest", "Woodlake", "Woodland", "Yorba Linda", "Yreka", "Yuba City", "Yucaipa", "Yucca Valley"],
  Florida: ["Jacksonville", "Miami", "Tampa", "Orlando", "St. Petersburg"],
  "New York": ["New York City", "Buffalo", "Rochester", "Albany", "Yonkers"],
  Texas: ["Austin", "Houston", "Dallas", "San Antonio", "Fort Worth"],
  Washington: ["Seattle", "Spokane", "Tacoma", "Vancouver", "Bellevue"]
};

//Google Places API
async function findBuyers(item, city) {
  const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": process.env.GOOGLE_API_KEY,
      "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.websiteUri,places.rating",
    },
    body: JSON.stringify({ textQuery: `${item} stores in ${city}`, maxResultCount: 10 }),
  });

  if (!response.ok) throw new Error(`Google API error: ${response.status}`);
  const data = await response.json();
  return (data.places || []).map((p) => ({
    name: p.displayName?.text || "Unknown",
    address: p.formattedAddress || "",
    website: p.websiteUri || "",
    rating: p.rating || null,
  }));
}
//Hunter.io API 
function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

//extract emails
function extractEmails(text) {
  const matches = text.match(
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
  );

  return [...new Set(matches || [])];
}

async function findEmailsWithHunter(domain) {
  const response = await fetch(
    `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&api_key=${process.env.HUNTER_API_KEY}`
  );
  const data = await response.json();
  if (data.errors && data.errors.length) {
    throw new Error(data.errors.map((e) => e.details || e.id).join(", "));
  }
  return data;
}

async function findEmailsFromWebsite(website) {
  const foundEmails = new Set();

  const urlsToTry = [
    website,
    website.replace(/\/$/, "") + "/contact",
    website.replace(/\/$/, "") + "/contact-us",
    website.replace(/\/$/, "") + "/about",
    website.replace(/\/$/, "") + "/about-us",
    website.replace(/\/$/, "") + "/pages/contact",
    website.replace(/\/$/, "") + "/get-in-touch",
    website.replace(/\/$/, "") + "/contact-us/",
    website.replace(/\/$/, "") + "/contact/",
    website.replace(/\/$/, "") + "/pages/contact-us",
  ];

  for (const url of urlsToTry) {
    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0"
        }
      });

      if (!response.ok) continue;

      const html = await response.text();

      const emails = extractEmails(html);

      emails.forEach(email => {
        const lower = email.toLowerCase();

        if (
          !lower.endsWith(".png") &&
          !lower.endsWith(".jpg") &&
          !lower.includes("example.com")
          ) {
            foundEmails.add(email);
            }
      });

    } catch (err) {
      console.log("Website scan failed:", url);
    }
  }

  return [...foundEmails];
}



app.get("/api/find-email", async (req, res) => {
  const { website } = req.query;

  if (!website) {
    return res.status(400).json({
      error: "Website required"
    });
  }

  try {
    const domain = extractDomain(website);

    if (!domain) {
      return res.status(400).json({
        error: "Could not extract domain"
      });
    }
    

    // WEBSITE SCAN
    const websiteEmails =
      await findEmailsFromWebsite(website);

    if (websiteEmails.length > 0) {
      return res.json({
        source: "website",
        data: {
          emails: websiteEmails.map(email => ({
            value: email,
            confidence: 95
          }))
        }
      });
    }


    try {
      const hunterData =
        await findEmailsWithHunter(domain);

      return res.json({
        source: "hunter",
        data: hunterData.data
      });

    } catch (err) {
      console.log(
        "Hunter failed:",
        err.message
      );
    }

    return res.status(404).json({
      error: "No email found"
    });

  } catch (err) {
    console.error(err);

    return res.status(500).json({
      error: err.message
    });
  }
});



//retail search focus
//Retail signals:
const RETAIL_WORDS = ["store", "shop", "boutique", "market", "emporium", "imports",
  "import", "trading", "gift", "gifts", "crystal", "crystals", "metaphysical",
  "spiritual", "gems", "gemstone", "supply", "supplies", "distributor", "wholesale",
  "warehouse", "co.", "company", "outfitters", "apothecary"];

//Service signals:businesses that only use a few bowls
const SERVICE_WORDS = ["therapy", "therapist", "healing center", "healing arts",
  "sound healing", "spa", "massage", "clinic", "counseling", "counselling",
  "reiki", "wellness center", "wellness centre", "studio", "retreat",
  "acupuncture", "chiropractic", "meditation cent", "hypnosis", "school",
  "institute", "sessions", "practitioner"];

function scoreSeller(place) {
  const name = (place.displayName?.text || "").toLowerCase();
  let score = 0;
  for (const w of RETAIL_WORDS) if (name.includes(w)) score += 2;
  for (const w of SERVICE_WORDS) if (name.includes(w)) score -= 3;


  const types = place.types || [];
  if (types.includes("store")) score += 3;
  if (types.some((t) => ["spa", "physiotherapist", "doctor"].includes(t))) score -= 3;

  return score;
}

async function searchPlaces(query) {
  const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": process.env.GOOGLE_API_KEY,
      "X-Goog-FieldMask": "places.displayName,places.formattedAddress,places.websiteUri,places.rating,places.types",
    },
    body: JSON.stringify({ textQuery: query, maxResultCount: 10 }),
  });
  const data = await response.json();
  return data.places || [];
}


async function findSellers(item, city) {
  const queries = [
    `${item} store in ${city}`,
    `${item} shop in ${city}`,
    `metaphysical store in ${city}`,
    `crystal shop in ${city}`,
    `spiritual gifts store in ${city}`,
    `yoga shop in ${city}`,
  ];

  const all = [];
  for (const q of queries) {
    try {
      all.push(...(await searchPlaces(q)));
    } catch (err) {
      console.error("Places query failed:", q, err.message);
    }
  }

  const unique = [...new Map(all.map((p) => [p.displayName?.text || p.websiteUri, p])).values()];

  return unique
    .map((p) => {
      const score = scoreSeller(p);
      const likelySeller = score >= 2;
      return {
        name: p.displayName?.text || "Unknown",
        address: p.formattedAddress || "",
        website: p.websiteUri || "",
        rating: p.rating || null,
        sellerScore: score,
        likelySeller,
        sellerTag: likelySeller ? "\u{1F6CD} Likely retailer" : "\u{1F9D8} Likely service provider",
      };
    })
    .sort((a, b) => b.sellerScore - a.sellerScore);
}

app.get("/api/find-sellers", async (req, res) => {
  const { item, city, state } = req.query;

  if (!item || !city || !state) {
    return res.status(400).json({
      error: "Missing item, city or state"
    });
  }

  try {
    const sellers = await findSellers(
      item,
      `${city}, ${state}`
    );

    const unique = [
      ...new Map(
        sellers.map(s => [s.name, s])
      ).values()
    ].sort((a, b) => b.sellerScore - a.sellerScore);

    res.json(unique);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: err.message
    });
  }
});

app.get("/api/find-buyers", async (req, res) => {
  const { item, city, state } = req.query;

  if (!item || !city || !state) {
    return res.status(400).json({
      error: "Missing item, city or state"
    });
  }

  try {
    const buyers = await findBuyers(
      item,
      `${city}, ${state}`
    );

    const unique = [
      ...new Map(
        buyers.map(b => [b.name, b])
      ).values()
    ];

    res.json(unique);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: err.message
    });
  }
});

function buildPitchEmail(unsubUrl, company) {
  return `
<p>Hello,</p>

<p>
I came across ${company || "your business"} and thought our handcrafted décor products might be a good fit for your store.
</p>
<p>
OM Enterprise supplies handcrafted décor and sound-healing products, including
<strong>lanterns, candle holders, decorative jars, singing bowls, meditation bells, steel tongue drums, and gongs</strong>.
</p>

<img src="cid:posterimage"
     alt="OM Enterprise Product Collection"
     style="max-width:500px;width:100%;height:auto;border:1px solid #e5e7eb;">
<p>If these products may be relevant to your store, I'd be happy to share our catalog, pricing, and additional product information.</p>

<p>
Thank you for your time and consideration.
</p>

<p>Best regards,</p>

<p>
  <img src="cid:companylogo"
       alt="OM Enterprise"
       style="width:90px;">
</p>

<p>
  <strong>Agatha Swett</strong><br>
  Sales Executive<br>
  <strong>OM Enterprise</strong><br>
  <a href="mailto:exportindia2026us@gmail.com">
    exportindia2026us@gmail.com
  </a><br>
  +91 93112 88662
</p>

<hr style="border:none;border-top:1px solid #eee;margin:24px 0;">
<p style="font-size:12px;color:#888;">
  You received this email because your store matches our wholesale buyer profile.<br>
  <a href="${unsubUrl}" style="color:#888;">Unsubscribe</a> · OM Enterprise
</p>
`;
}

function buildPitchText(unsubUrl, company) {
  return [
    "Hello,",
    "",
    `I came across ${company || "your business"} and thought our product range might be relevant to your store.`,
    "",
    "OM Enterprise supplies handcrafted décor and sound-healing products including lanterns, candle holders, decorative jars, singing bowls, meditation bells, steel tongue drums, and gongs",
    "",
    
    "If these products may be relevant to your store, I'd be happy to share our catalog, pricing, and additional product information.",
    "",
    "Thank you for your time and consideration.",
    "",
    "Best regards,",
    "",
    "Name: Agatha Swett",
    "",
    "OM Enterprise",
    "",
    "----",
    `Unsubscribe: ${unsubUrl}`,
  ].join("\n");
}

app.post("/api/send-email", express.json(), async (req, res) => {

 

  const { to, buyerName, sellerName, item, country, company, website, category, subject, message } = req.body;
  if (!to || !to.includes("@")) {
    return res.status(400).json({ error: "Valid buyer email required" });
  }
  if (isUnsubscribed(to)) {
    return res.status(400).json({
      error: "Unsubscribed contact"
    });
  }
  if (dailyLimitRemaining() <= 0) {
    return res.status(429).json({
      error: `Daily warmup limit reached (${DAILY_SEND_LIMIT}/day). Try again tomorrow.`,
    });
  }
  
  
  const unsubUrl = `http://localhost:3000/unsubscribe?email=${encodeURIComponent(to)}`;
  //const unsubUrl = `https://buyer-finder-pyoa.onrender.com/unsubscribe?email=${encodeURIComponent(to)}`;
  const finalMessage = message || buildPitchText(unsubUrl, company);
  try {
    await transporter.sendMail({
      from: `"OM Enterprise" <${process.env.GMAIL_USER}>`,
      to,
      cc: process.env.SENDER_EMAIL,
      subject: subject || PITCH_SUBJECT,
      html: buildPitchEmail(unsubUrl, company),
      text: buildPitchText(unsubUrl, company),
      attachments: [
      {
        filename:"logo.png",
        path: "./homeint/logo.png",
        cid: "companylogo"
      },
      {
        filename: "Poster.jpeg",
        path: "./homeint/Poster.jpeg",
        cid: "posterimage"
      }],
      headers: {"List-Unsubscribe": `<${unsubUrl}>`},
    });
    savePitch({
      sentAt: new Date().toISOString(),
      buyerName,
      company,
      email: to,
      item,
      country,
      website,
      category,
      sellerName,
      subject: subject || PITCH_SUBJECT,
    });
   
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Email failed to send" });
  }
});

app.get("/api/pitches", (req, res) => {
  res.json(loadPitches());
});

//Bulk send
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.post("/api/send-email-bulk", express.json(), async (req, res) => {

  if (req.headers["x-dashboard-token"] !== process.env.DASHBOARD_TOKEN) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { pitches, subject } = req.body;
  if (!Array.isArray(pitches) || !pitches.length) {
    return res.status(400).json({ error: "pitches array required" });
  }
  if (pitches.length > 100) {
    return res.status(400).json({ error: "Max 100 emails per bulk send (Resend daily limit)" });
  }

  const remaining = dailyLimitRemaining();
  if (remaining <= 0) {
    return res.status(429).json({
      error: `Limit reached (${DAILY_SEND_LIMIT}/day). Try again tomorrow.`,
    });
  }

  const alreadySent = new Set(loadPitches().map((p) => (p.email || "").toLowerCase()));
  const unsubscribed = loadUnsubscribed();
  const results = [];
  let sentThisBatch = 0;
  

  for (const p of pitches) {
    const to = (p.to || "").trim();
    const emailKey = to.toLowerCase();
    if (unsubscribed.has(emailKey)) {
      results.push({
        status: "skipped",
        error: "Unsubscribed"
      });
      continue;
    }

    if (!to.includes("@")) {
      results.push({ status: "failed", error: "Invalid email" });
      continue;
    }
    if (alreadySent.has(emailKey)) {
      results.push({ status: "skipped", error: "Already pitched" });
      continue;
    }
    if (sentThisBatch >= remaining) {
      results.push({ status: "skipped", error: "Daily warmup limit reached" });
      continue;
    }
    const unsubUrl =`http://localhost:3000/unsubscribe?email=${encodeURIComponent(to)}`;
    //const unsubUrl =`https://buyer-finder-pyoa.onrender.com/unsubscribe?email=${encodeURIComponent(to)}`;
    try {
      await transporter.sendMail({
        from: `"OM Enterprise" <${process.env.GMAIL_USER}>`,
        to,
        cc: process.env.SENDER_EMAIL,
        subject: subject || PITCH_SUBJECT,
        html: buildPitchEmail(unsubUrl, p.company),
        text: buildPitchText(unsubUrl, p.company),
        attachments: [
        {
          filename: "logo.png",
          path: "./homeint/logo.png",
          cid: "companylogo"
        },
        {
          filename: "Poster.jpeg",
          path: "./homeint/Poster.jpeg",
          cid: "posterimage"
        }
        ],
        headers: {"List-Unsubscribe": `<${unsubUrl}>`},
      });
      savePitch({
        sentAt: new Date().toISOString(),
        buyerName: p.buyerName,
        company: p.company,
        email: to,
        item: p.item,
        country: p.country,
        website: p.website,
        category: p.category,
        sellerName: p.sellerName,
        subject: subject || PITCH_SUBJECT,
        bulk: true,
      });
      alreadySent.add(emailKey);
      
      sentThisBatch++;
      results.push({ status: "sent" });
    } catch (err) {
      console.error("Bulk send failed for", to, err);
      results.push({ status: "failed", error: "Email failed to send" });
    }

    await sleep(2000);
  }

  res.json({
    results,
    summary: {
      sent: results.filter((r) => r.status === "sent").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      failed: results.filter((r) => r.status === "failed").length,
    },
  });
});

app.listen(3000, () => console.log("Server running on http://localhost:3000"));
