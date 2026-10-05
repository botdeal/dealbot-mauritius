(function () {
  "use strict";
  const t = window.DealBotI18n.t;
  // Capture callback errors before Supabase consumes the URL fragment.
  // Never render the provider's raw error_description (untrusted URL input).
  const authCallbackParams = new URLSearchParams(window.location.hash.slice(1));
  const authCallbackError = authCallbackParams.has('error')
    ? {code: authCallbackParams.get('error_code') || 'callback_error'} : null;
  /* =========================================================
     SUPABASE — CONFIGURATION
  ========================================================== */

  const SUPABASE_URL = "https://rrcxlohsbxfldflqfgqx.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable__EqQ0t_cPDXO-bmsHzWERA_ZLAHck9d";

  if (!window.supabase || !window.DealBotBackend) {
    document.getElementById('catalogStatus').querySelector('span').textContent=t("Le site n’a pas pu se charger. Rechargez la page.");
    return;
  }
  const db = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    {global:{fetch:(url,options={})=>fetch(url,{...options,signal:options.signal ? AbortSignal.any([options.signal,AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000)})}}
  );
  /* =========================================================
     DEALBOT — FRONTEND CORE
     Intégration du catalogue existant
  ========================================================== */
  /* =========================================================
     SUPABASE — AUTHENTICATION
  ========================================================== */

  let currentSession = null;
  let currentUser = null;
  let currentProfile = null;

  async function loadSupabaseProfile(userId) {
    const { data, error } = await db
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();

    if (error) {
      console.error("DealBot — Profile error:", error);
      throw error;
    }

    return data;
  }

  let authRevision = 0;
  let personalReady = false;
  let saveQueue = Promise.resolve();
  let saveGeneration = 0;
  let personalRevision = 0;
  let confirmedPersonalState = null;
  let api;
  async function restoreSession(session) {
    const nextId = session?.user?.id || null;
    // SIGNED_IN can also mean a refocused tab. Keep pending edits for this account.
    if (nextId && nextId === currentUser?.id && personalReady) {
      currentSession = session;
      currentUser = session.user;
      return;
    }
    const revision = ++authRevision;
    ++catalogRevision;
    ++personalRevision;
    personalReady = false;
    confirmedPersonalState = null;
    currentSession = session;
    currentUser = session?.user || null;
    currentProfile = null;
    ADMIN_DEALS = [];
    document.getElementById('adminDealsBody').replaceChildren();
    document.getElementById('adminMessages').replaceChildren();
    state.favorites = []; state.compare = []; state.alerts = [];
    document.getElementById('saveStatus').textContent = '';
    document.getElementById('retryAccount').hidden = true;
    updateAccountUI();
    refreshCurrentPage();
    try {
      if (nextId) {
        const profile = await apiChecked(db.from('profiles').select('*').eq('id',nextId).single());
        const personal = await api.personal(nextId);
        if (revision !== authRevision) return;
        currentProfile = profile;
        confirmedPersonalState = JSON.parse(JSON.stringify(personal));
        Object.assign(state, personal);
      }
      if (revision !== authRevision) return;
      personalReady = true;
      updateAccountUI();
      await loadCatalogFromSupabase();
    } catch (error) {
      if (revision === authRevision) {
        showToast(t("Connexion aux données impossible. Réessayez."));
        document.getElementById('retryAccount').hidden = !nextId;
      }
      console.error('Account restore failed', error.message);
      if (revision === authRevision) await loadCatalogFromSupabase();
    }
  }
  async function initializeSupabaseAuth() {
    const revision = authRevision;
    const {data, error} = await db.auth.getSession();
    if (revision !== authRevision) return;
    if (error) { showToast(t("Session indisponible. Réessayez.")); await restoreSession(null); }
    else await restoreSession(data.session);
    if (authCallbackError) {
      // Remove only this failed callback, preserving normal route URLs.
      if (new URLSearchParams(window.location.hash.slice(1)).has('error')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search + '#home');
      }
      openModal(loginModal);
      authFeedback('login', authErrorMessage(authCallbackError));
    }
  }
  // Never await Supabase calls inside onAuthStateChange (auth lock).
  db.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') return;
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') openModal(document.getElementById('recoveryModal'));
      restoreSession(session);
    }, 0);
  });
  const apiChecked = query => window.DealBotBackend.checked(query);

  const preferences = {
    getItem(key) { try { return localStorage.getItem(key); } catch { return null; } },
    setItem(key,value) { try { localStorage.setItem(key,value); } catch {} }
  };
  const STORAGE = {
  favorites: "dealbot_favorites_v2",
  compare: "dealbot_compare_v2",
  alerts: "dealbot_alerts_v2",
  language: window.DealBotI18n.storageKey,
  adminDeals: "dealbot_admin_deals_v2"
};


  const MAX_COMPARE = 4;
  const DEALS_PER_PAGE = 8;

  /* =========================================================
     CATALOGUE
     Ces données servent à tester le fonctionnement du site.
     Les vraies offres seront ensuite fournies par le backend.
  ========================================================== */

  const CATEGORIES = [
    { id: "technology", fr: "Technologie", en: "Technology" },
    { id: "gaming", fr: "Gaming", en: "Gaming" },
    { id: "fashion", fr: "Mode", en: "Fashion" },
    { id: "home", fr: "Maison", en: "Home" },
    { id: "travel", fr: "Voyage", en: "Travel" },
    { id: "software", fr: "Logiciels", en: "Software" },
    { id: "beauty", fr: "Beauté", en: "Beauty" },
    { id: "sports", fr: "Sport", en: "Sports" },
    { id: "accessories", fr: "Accessoires", en: "Accessories" }
  ];

  const commerce = window.DealBotCommerce;
  const universal = window.DealBotSearch;
  const searchCache = new Map(), searchTickets = new Map();
  let lastSearchKey = null;
  let market = {country:'',currency:''}, exchange = null;
  try { const saved=JSON.parse(localStorage.getItem('dealbot_market_v1')); if(saved && (saved.country==='' || commerce.currencies[saved.country])) market={country:saved.country,currency:Object.values(commerce.currencies).includes(saved.currency)?saved.currency:''}; } catch {}
  let ALL_MARKET_DEALS = [];
  let DEALS = [];
  let ADMIN_DEALS = [];
  let catalogRevision = 0;
  let currencyChosen = false;
  function catalogueCurrency() {
    return DEALS.some(d => d.currency === 'MUR') ? 'MUR' : (DEALS[0]?.currency || 'MUR');
  }
  let catalogState = 'loading';
  async function loadCatalogFromSupabase() {
    const revision = ++catalogRevision;
    catalogState = 'loading';
    showCatalogStatus();
    try {
      const result = await api.catalog();
      if (revision !== catalogRevision) return;
      ADMIN_DEALS = currentProfile?.role === 'admin' ? result.deals : [];
      ALL_MARKET_DEALS = result.deals.filter(d => d.published);
      DEALS = ALL_MARKET_DEALS.filter(d=>commerce.available(d,market.country));
      if (!currencyChosen) state.filters.currency = catalogueCurrency();
      CATEGORIES.splice(0,CATEGORIES.length,...result.categories.filter(c=>c.is_active).sort((a,b)=>a.sort_order-b.sort_order).map(c=>({id:c.slug,fr:c.name_fr,en:c.name_en})));
      catalogState = 'ready';
      populateFilters();
      refreshCurrentPage();
    } catch (error) {
      if (revision !== catalogRevision) return;
      DEALS = []; ADMIN_DEALS = []; catalogState = 'error';
      refreshCurrentPage();
      console.error('Catalog failed', error.message);
    }
    showCatalogStatus();
  }
  function showCatalogStatus() {
    const el = document.getElementById('catalogStatus');
    el.hidden = catalogState === 'ready' && DEALS.length > 0;
    el.querySelector('span').textContent = catalogState === 'loading' ? t("Chargement des offres…") : catalogState === 'error'
      ? t("Le catalogue est indisponible. Réessayez dans un instant.") : t("Aucune offre publiée pour le moment.");
    el.querySelector('button').hidden = catalogState !== 'error';
  }

  /* =========================================================
     STATE
  ========================================================== */

  const state = {
    lang: preferences.getItem(STORAGE.language) || "fr",

    favorites: [],

    compare: [],

    alerts: [],

    visibleDeals: DEALS_PER_PAGE,

    filters: {
      currency: "MUR",
      search: "",
      category: "",
      minPrice: "",
      maxPrice: "",
      discount: "0",
      store: "",
      score: "0",
      sort: "score"
    },

    currentDealId: null
  };

  /* =========================================================
     HELPERS
  ========================================================== */

  function safeParse(value, fallback) {
    try {
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, function (character) {
      const map = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
      };

      return map[character];
    });
  }

  function getDeal(id) {
    return DEALS.find(function (deal) {
      return deal.id === Number(id);
    });
  }

  function getCategory(id) {
    return CATEGORIES.find(function (category) {
      return category.id === id;
    });
  }

  function categoryName(id) {
    const category = getCategory(id);

    if (!category) {
      return id;
    }

    return category[state.lang] || category.fr;
  }

  function nativeMoney(value, currency = "MUR") {
    return new Intl.NumberFormat(
      state.lang === "fr" ? "fr-FR" : "en-GB",
      {
        style: "currency",
        currency,
        maximumFractionDigits: 2
      }
    ).format(value);
  }

  function money(value,currency="MUR") {
    const converted=market.currency && market.currency!==currency ? commerce.convert(value,currency,market.currency,exchange) : null;
    return converted===null ? nativeMoney(value,currency) : '≈ '+nativeMoney(converted,market.currency)+' ('+nativeMoney(value,currency)+')';
  }
  function marketNotice() {
    document.getElementById('marketCountry').value=market.country;
    document.getElementById('marketCurrency').value=market.currency;
    document.getElementById('marketNotice').textContent=t("Livraison à confirmer chez le marchand.")+' '+(exchange?.rates?t("Conversion indicative · taux du")+' '+new Date(exchange.date).toLocaleDateString(state.lang):t("Conversion indisponible : prix d’origine."));
  }
  function applyMarket() {
    lastSearchKey=null;
    DEALS=ALL_MARKET_DEALS.filter(d=>commerce.available(d,market.country));
    marketNotice(); refreshCurrentPage();
  }
  async function initMarket() {
    for(const [id,key] of [['marketCountry','country'],['marketCurrency','currency']]) document.getElementById(id).addEventListener('change',event=>{
      market[key]=event.target.value;
      if(key==='country') market.currency=commerce.currencies[market.country]||'';
      try{localStorage.setItem('dealbot_market_v1',JSON.stringify(market));}catch{}
      applyMarket();
    });
    marketNotice();
    if(typeof window.fetch!=='function')return;
    try {
      const response=await fetch('/api/market'); if(!response.ok)return;
      exchange=await response.json();
      let manual=false;try{manual=!!localStorage.getItem('dealbot_market_v1');}catch{}
      if(!manual&&commerce.currencies[exchange.country])market={country:exchange.country,currency:commerce.currencies[exchange.country]};
      applyMarket();
    }catch{}
  }

  function discount(deal) {
    if (!deal.oldPrice || deal.oldPrice <= deal.price) {
      return 0;
    }

    return Math.round(
      (1 - deal.price / deal.oldPrice) * 100
    );
  }

  function availabilityText(status) {
    if (status === "unknown") return t("Stock non confirmé");
    if (status === "limited") return t("Stock limité");
    if (status === "outofstock") return t("Épuisé");
    return t("Disponible");
  }

  function scoreQuality(score) {
    if (score >= 85) {
      return {
        className: "quality-top",
        label: t("Très intéressant")
      };
    }

    if (score >= 70) {
      return {
        className: "quality-good",
        label: t("Intéressant")
      };
    }

    return {
      className: "quality-fair",
      label: t("À vérifier")
    };
  }

  function estimatedTrend() {
    return {className:'trend-stable',label:t("Voir l’historique")};
  }

  function requireAccount() {
    if (!currentUser) { openModal(loginModal); showToast(t("Connectez-vous pour enregistrer votre sélection.")); return false; }
    if (!personalReady) { showToast(t("Chargement du compte en cours.")); return false; }
    return true;
  }
  function saveState() {
    if (!currentUser || !personalReady) return Promise.resolve(false);
    const userId = currentUser.id, revision = authRevision, generation=saveGeneration;
    ++personalRevision;
    const snapshot = JSON.parse(JSON.stringify({favorites:state.favorites,compare:state.compare,alerts:state.alerts}));
    const status = document.getElementById('saveStatus');
    status.textContent = 'Enregistrement…';
    saveQueue = saveQueue.then(async () => {
      if (revision !== authRevision || currentUser?.id !== userId || generation !== saveGeneration) return false;
      try {
        const saved = await api.savePersonal(snapshot, confirmedPersonalState);
        if (revision === authRevision) {
          confirmedPersonalState = JSON.parse(JSON.stringify(saved || snapshot));
          status.textContent = t("Enregistré dans votre compte");
        }
        return true;
      } catch (error) {
        if (revision === authRevision) {
          saveGeneration++;
          status.textContent = t("Échec de sauvegarde. Rechargez vos données avant de réessayer.");
          personalReady = false;
          showToast(error.code === '40001' ? t("Votre sélection a changé sur un autre appareil. La modification n’a pas été enregistrée.") : t("La modification n’a pas été enregistrée."));
          try { const data = await api.personal(userId); if (revision === authRevision) { confirmedPersonalState=JSON.parse(JSON.stringify(data)); Object.assign(state,data); personalReady=true; refreshCurrentPage(); } }
          catch { if (revision === authRevision) document.getElementById('retryAccount').hidden = false; }
        }
        return false;
      }
    });
    return saveQueue;
  }

  /* =========================================================
     TOAST
  ========================================================== */

  let toastTimer = null;

  function showToast(message) {
    const toast = document.getElementById("toast");

    if (!toast) return;

    toast.textContent = message;
    toast.classList.add("show");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(function () {
      toast.classList.remove("show");
    }, 2600);
  }

  /* =========================================================
     ROUTING
  ========================================================== */

  const ROUTES = [
  "home",
  "explore",
  "categories",
  "deal",
  "compare",
  "intelligence",
  "favorites",
  "alerts",
  "profile",
  "how",
  "about",
  "contact",
  "privacy",
  "terms",
  "admin"
];

  function navigate(page, options) {
    options = options || {};

    if (!ROUTES.includes(page)) {
      page = "home";
    }

    document
      .querySelectorAll("[data-page-section]")
      .forEach(function (section) {
        section.classList.remove("active");
      });

    const target = document.querySelector(
      '[data-page-section="' + page + '"]'
    );

    if (!target) {
      return;
    }

    target.classList.add("active");

    document
      .querySelectorAll("[data-page]")
      .forEach(function (link) {
        link.classList.toggle(
          "active",
          link.getAttribute("data-page") === page
        );
      });

    closeMobileMenu();

    if (!options.keepScroll) {
      window.scrollTo(0, 0);
    }

    if (page === "home") {
      renderHome();
    }

    if (page === "explore") {
      renderExplore();
    }

    if (page === "categories") {
      renderCategories();
    }

    if (page === "deal") {
      renderDealDetail();
    }

    if (page === "compare") {
      renderComparePicker();
    }

    if (page === "intelligence") {
      renderIntelligence();
    }

    if (page === "favorites") {
      renderFavorites();
    }

    if (page === "alerts") {
      renderAlerts();
    }

    if (page === "profile") {
      renderProfile();
    }

if (page === "admin") {
  renderAdmin();
}
}
  function updateHash(page) {
    if (window.location.hash !== "#" + page) {
      window.location.hash = page;
    } else {
      navigate(page);
    }
  }

  document.addEventListener("click", function (event) {
    const pageLink = event.target.closest("[data-page]");

    if (!pageLink) return;

    event.preventDefault();

    const page = pageLink.getAttribute("data-page");

    updateHash(page);
  });

  window.addEventListener("hashchange", function () {
    let hash = window.location.hash
      .replace("#", "")
      .trim();

    if (!hash) {
      hash = "home";
    }

    if (hash.startsWith("deal-")) {
      const dealId = Number(
        hash.replace("deal-", "")
      );

      if (Number.isSafeInteger(dealId) && dealId > 0) {
        state.currentDealId = dealId;
        navigate("deal");
        return;
      }
    }

    if (ROUTES.includes(hash)) {
      navigate(hash);
      return;
    }

    navigate("home");
  });

  /* =========================================================
     MOBILE MENU
  ========================================================== */

  const hamburger = document.getElementById("hamburger");
  const mobileNav = document.getElementById("mobileNav");

  mobileNav.inert = true;

  function closeMobileMenu() {
    mobileNav.inert = true;
    mobileNav.classList.remove("open");

    hamburger.setAttribute(
      "aria-expanded",
      "false"
    );
  }

  hamburger.addEventListener("click", function () {
    const opened =
      mobileNav.classList.toggle("open");

    mobileNav.inert = !opened;
    document.querySelector(".site-header").classList.remove("header-away");
    hamburger.setAttribute(
      "aria-expanded",
      String(opened)
    );
  });

  // Small direction threshold prevents jitter; focused controls stay reachable.
  const motionHeader = document.querySelector(".site-header");
  let headerScrollY = Math.max(0, window.scrollY);
  window.addEventListener("scroll", function () {
    const y = Math.max(0, window.scrollY);
    const delta = y - headerScrollY;
    if (Math.abs(delta) < 8 && y > 120) return;
    const keepVisible = y <= 120 || delta < 0 || mobileNav.classList.contains("open") ||
      motionHeader.contains(document.activeElement) || document.querySelector(".modal.open, .account-menu.open") ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    motionHeader.classList.toggle("header-away", !keepVisible);
    headerScrollY = y;
  }, { passive: true });
  motionHeader.addEventListener("focusin", () => motionHeader.classList.remove("header-away"));
  window.addEventListener("hashchange", () => motionHeader.classList.remove("header-away"));

  /* =========================================================
     PRODUCT CARD
  ========================================================== */

  function buildProductCard(deal) {
    const saved =
      state.favorites.includes(deal.id);

    const compared =
      state.compare.includes(deal.id);

    const trend =
      estimatedTrend(deal);

    const quality =
      scoreQuality(deal.score);

    const dealDiscount =
      discount(deal);

    const card =
      document.createElement("article");

    card.className = "product-card";

    card.innerHTML = `
      <div class="product-thumb">

        ${
          dealDiscount > 0
            ? `<span class="discount-tag">-${dealDiscount}%</span>`
            : ""
        }

        <button
          type="button"
          class="save-toggle ${saved ? "saved" : ""}"
          data-save="${deal.id}"
          aria-label="${t("Enregistrer cette offre" )}"
        >
          ${saved
            ? (t("Enregistré"))
            : (t("Enregistrer"))}
        </button>

        <span class="thumb-mark">
          ${escapeHTML(
            deal.name
              .split(" ")
              .slice(0, 2)
              .map(function (word) {
                return word.charAt(0);
              })
              .join("")
              .toUpperCase()
          )}
        </span>
      </div>

      <div class="product-body">

        <span class="product-cat">
          ${escapeHTML(categoryName(deal.category))}
        </span>

        <h3 class="product-name">
          ${escapeHTML(deal.name)}
        </h3>

        <span class="product-store">
          ${escapeHTML(deal.store)}
        </span>

        <div class="price-row">

          <span class="price-now">
            ${money(deal.price, deal.currency)}
          </span>

          ${
            deal.oldPrice > deal.price
              ? `<span class="price-old">
                   ${money(deal.oldPrice, deal.currency)}
                 </span>`
              : ""
          }

        </div>

        <details class="dealbot-insight">
        <summary>DealBot <span>${deal.score}/100</span></summary>
        <div class="trend-row ${trend.className}">
          ${
            t("Indication récente : ")
          }
          ${trend.label}
        </div>

        <div class="score-row">

          <span
            class="quality-tag ${quality.className}"
          >
            ${escapeHTML(quality.label)}
          </span>

          <span class="score-pill">
            ${deal.score}/100
          </span>

          <span>
            ${availabilityText(deal.availability)}
          </span>

        </div>

        </details>
        <label class="compare-check">

          <input
            type="checkbox"
            data-compare="${deal.id}"
            ${compared ? "checked" : ""}
          >

          ${
            t("Comparer")
          }

        </label>

        <div class="card-actions">

          <button
            type="button"
            class="btn ghost"
            data-detail="${deal.id}"
          >
            ${
              t("Détails")
            }
          </button>

          <button
            type="button"
            class="btn ghost"
            data-price-alert="${deal.id}"
          >
            ${
              t("Alerte prix")
            }
          </button>

        </div>

      </div>
    `;

    if (deal.imageUrl) {
      const img=document.createElement('img'); img.src=deal.imageUrl; img.alt=deal.name; img.loading='lazy'; img.referrerPolicy='no-referrer';
      img.decoding='async'; img.width=600; img.height=600;
      const imageButton=document.createElement('button'); imageButton.type='button'; imageButton.className='product-image-link';
      imageButton.dataset.detail=String(deal.id); imageButton.setAttribute('aria-label',t("Détails")+' — '+deal.name);
      imageButton.appendChild(img); card.querySelector('.product-thumb').appendChild(imageButton);
      card.querySelector('.thumb-mark').hidden=true;
      img.onerror=()=>{imageButton.remove();card.querySelector('.thumb-mark').hidden=false;};
    }
    return card;
  }

  function bindProductEvents(container) {
    if (!container) return;

    container
      .querySelectorAll("[data-save]")
      .forEach(function (button) {
        button.addEventListener(
          "click",
          function () {
            toggleFavorite(
              Number(
                button.getAttribute("data-save")
              )
            );
          }
        );
      });

    container
      .querySelectorAll("[data-compare]")
      .forEach(function (checkbox) {
        checkbox.addEventListener(
          "change",
          function () {
            const id = Number(
              checkbox.getAttribute(
                "data-compare"
              )
            );

            const success =
              toggleCompare(id);

            if (!success) {
              checkbox.checked = false;
            }
          }
        );
      });

    container
      .querySelectorAll("[data-detail]")
      .forEach(function (button) {
        button.addEventListener(
          "click",
          function () {
            openDeal(
              Number(
                button.getAttribute(
                  "data-detail"
                )
              )
            );
          }
        );
      });

    container
      .querySelectorAll("[data-price-alert]")
      .forEach(function (button) {
        button.addEventListener(
          "click",
          function () {
            openAlertForDeal(
              Number(
                button.getAttribute(
                  "data-price-alert"
                )
              )
            );
          }
        );
      });
  }

  /* =========================================================
     FAVORITES
  ========================================================== */

  function toggleFavorite(id) {
    if (!requireAccount()) return;
    const index =
      state.favorites.indexOf(id);

    if (index === -1) {
      state.favorites.push(id);

      showToast(
        t("Mise à jour des favoris…")
      );
    } else {
      state.favorites.splice(index, 1);

      showToast(
        t("Offre retirée des favoris.")
      );
    }

    saveState();
    refreshCurrentPage();
  }

  function renderFavorites() {
    const grid =
      document.getElementById("favoriteDeals");

    const empty =
      document.getElementById("favoritesEmpty");

    grid.innerHTML = "";

    const favorites =
      DEALS.filter(function (deal) {
        return state.favorites.includes(
          deal.id
        );
      });

    if (!state.favorites.length) {
      empty.hidden = false;
      return;
    }

    empty.hidden = true;

    favorites.forEach(function (deal) {
      grid.appendChild(
        buildProductCard(deal)
      );
    });

    bindProductEvents(grid);
    state.favorites.filter(id => !getDeal(id)).forEach(id => {
      grid.appendChild(unavailableSelection(() => toggleFavorite(id)));
    });
  }

  function unavailableSelection(remove) {
    const item = document.createElement('article'); item.className = 'state-box';
    const label = document.createElement('p');
    label.textContent = t("Cette offre est indisponible dans le catalogue actuel.");
    const button = document.createElement('button'); button.type = 'button'; button.className = 'btn ghost small';
    button.dataset.removeUnavailable = '';
    button.textContent = t("Retirer de la sélection");
    button.addEventListener('click', remove); item.append(label, button); return item;
  }

  /* =========================================================
     HOME
  ========================================================== */

  const interestCache = new Map();
  function interestFor(deal) {return interestCache.get(market.country)?.rows?.get(deal.id);}
  function interestOrder(a,b) {
    const x=interestFor(a),y=interestFor(b);
    return Number(!!y?.signals?.market_confirmed)-Number(!!x?.signals?.market_confirmed)
      || (y?.priority||0)-(x?.priority||0) || b.score-a.score || a.id-b.id;
  }
  function interestLabel(deal) {
    const s=interestFor(deal)?.signals;if(!s)return '';
    if(s.dealbot_country_interest)return t("Intérêt observé sur DealBot")+' · '+(market.country||t("Tous pays"));
    if(Number(s.price_drop_pct)>0&&Number(s.price)===deal.price&&s.currency===deal.currency)return t("Baisse observée")+' −'+Number(s.price_drop_pct).toFixed(2)+' % · '+t("7 derniers jours");
    if(s.saved_global||s.alerts_global||s.clicks_global)return t("Intérêt observé sur DealBot")+' · '+t("Tous pays");
    return s.recently_added?t("Récemment ajouté"):'';
  }
  function loadInterest() {
    if(typeof api?.interest!=='function')return;
    const country=market.country,old=interestCache.get(country);
    if(old&&(old.pending||Date.now()-old.at<300000))return;
    const entry={at:Date.now(),pending:true,rows:old?.rows||new Map()};interestCache.set(country,entry);
    api.interest(country).then(rows=>{
      entry.rows=new Map(rows.filter(r=>Date.now()-Date.parse(r.calculated_at)<7200000).map(r=>[Number(r.deal_id),r]));
      entry.pending=false;
      if(market.country===country&&['home','intelligence'].includes(document.querySelector('[data-page-section].active')?.getAttribute('data-page-section')))refreshCurrentPage();
    }).catch(()=>{entry.pending=false;});
  }
  function renderHome() {
    loadInterest();
    renderStats();
    renderFeatured();
    renderHomeCategories();
    renderDiscoveryShelves();
    const suggestions=document.querySelector('.search-examples');
    suggestions.replaceChildren();
    CATEGORIES.filter(category=>DEALS.some(deal=>deal.category===category.id)).slice(0,4).forEach(category=>{
      const button=document.createElement('button');button.type='button';button.textContent=categoryName(category.id);
      button.addEventListener('click',()=>{state.filters.category=category.id;state.filters.search='';state.visibleDeals=DEALS_PER_PAGE;populateFilters();updateHash('explore');});
      suggestions.appendChild(button);
    });
  }

  function renderDiscoveryShelves() {
    const visual = DEALS.filter(deal => deal.imageUrl).slice().sort(interestOrder);
    const picks = []; const categories = new Set();
    for (const deal of visual) if (!categories.has(deal.category)) { picks.push(deal); categories.add(deal.category); }
    for (const deal of visual) if (picks.length < 12 && !picks.includes(deal)) picks.push(deal);
    const discounts = visual.filter(deal => discount(deal)>0).sort((a,b) => discount(b)-discount(a)).slice(0,12);
    for (const [id, items, section] of [['discoveryRail',picks.slice(0,12),'discoveryStage'],['discountRail',discounts,'discountShelf']]) {
      const rail = document.getElementById(id); rail.replaceChildren();
      document.getElementById(section).hidden = !items.length;
      items.forEach((deal,index) => {
        const card=document.createElement('button');card.type='button';card.className='discovery-tile';card.dataset.detail=String(deal.id);
        card.setAttribute('aria-label',t('Détails')+' — '+deal.name);
        const image=document.createElement('img');image.src=deal.imageUrl;image.alt='';image.width=260;image.height=220;
        image.loading=id==='discoveryRail'&&index<4?'eager':'lazy';image.decoding='async';image.referrerPolicy='no-referrer';
        image.onerror=()=>{ image.remove(); };
        const name=document.createElement('span');name.className='discovery-name';name.textContent=deal.name;
        const price=document.createElement('strong');price.textContent=money(deal.price,deal.currency);
        const store=document.createElement('small');store.textContent=deal.store;
        card.append(image,name,price,store);
        const reason=interestLabel(deal);if(reason){const label=document.createElement('small');label.className='interest-label';label.textContent=reason;card.append(label);}
        if(id==='discountRail'){const badge=document.createElement('b');badge.className='discovery-discount';badge.textContent='−'+discount(deal)+'%';card.append(badge);}
        rail.appendChild(card);
      });
      bindProductEvents(rail);
    }
  }
  document.querySelectorAll('[data-shelf]').forEach(button => button.addEventListener('click', () => {
    const rail=document.getElementById(button.dataset.shelf);
    rail.scrollBy({left:Number(button.dataset.direction)*rail.clientWidth*.8,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  }));
  // One frame per pointer update, only for a mouse; no mobile motion loop.
  let tiltCard=null, tiltFrame=0;
  document.addEventListener('pointermove', event => {
    if(event.pointerType!=='mouse'||!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches)return;
    const card=event.target.closest('.discovery-tile');
    if(tiltCard!==card){tiltCard?.style.removeProperty('--tilt-x');tiltCard?.style.removeProperty('--tilt-y');tiltCard=card;}
    if(!card||tiltFrame)return;
    tiltFrame=requestAnimationFrame(()=>{tiltFrame=0;if(tiltCard!==card)return;const r=card.getBoundingClientRect();card.style.setProperty('--tilt-x',((event.clientY-r.top)/r.height-.5)*-5+'deg');card.style.setProperty('--tilt-y',((event.clientX-r.left)/r.width-.5)*5+'deg');});
  },{passive:true});
  document.addEventListener('pointerout',event=>{if(!event.relatedTarget){tiltCard?.style.removeProperty('--tilt-x');tiltCard?.style.removeProperty('--tilt-y');tiltCard=null;}});

  function renderStats() {
    document.getElementById(
      "statDeals"
    ).textContent = DEALS.length;

    document.getElementById(
      "statCategories"
    ).textContent = CATEGORIES.length;

    const stores =
      new Set(
        DEALS.map(function (deal) {
          return deal.store;
        })
      );

    document.getElementById(
      "statStores"
    ).textContent = stores.size;
  }

  let homeVisible = 24;

  function renderFeatured() {
    const grid =
      document.getElementById(
        "featuredDeals"
      );

    const empty =
      document.getElementById(
        "featuredEmpty"
      );

    grid.innerHTML = "";

    // Keep editorial picks first; diversify the remaining score-ranked discovery by category.
    const ranked = DEALS.slice().sort((a,b) => Number(b.featured)-Number(a.featured) || interestOrder(a,b));
    const ordered = ranked.filter(deal => deal.featured);
    const buckets = new Map();
    ranked.filter(deal => !deal.featured).forEach(deal => {
      if (!buckets.has(deal.category)) buckets.set(deal.category, []);
      buckets.get(deal.category).push(deal);
    });
    for (let position=0; ordered.length < ranked.length; position++) {
      for (const bucket of buckets.values()) if (bucket[position]) ordered.push(bucket[position]);
    }
    const featured = ordered.slice(0, homeVisible);

    if (!featured.length) {
      empty.hidden = false;
      return;
    }

    empty.hidden = true;

    featured.forEach(function (deal) {
      grid.appendChild(
        buildProductCard(deal)
      );
    });

    bindProductEvents(grid);
    if (homeVisible < DEALS.length) {
      const more = document.createElement('button');
      more.type = 'button'; more.className = 'btn ghost discovery-more';
      more.textContent = t("Voir plus d’offres");
      more.addEventListener('click', () => {
        const previous = homeVisible;
        homeVisible += 24; renderFeatured();
        grid.querySelectorAll('.product-image-link')[previous]?.focus({preventScroll:true});
      });
      grid.appendChild(more);
    }
  }

  function renderHomeCategories() {
    renderCategoryGrid(
      document.getElementById(
        "homeCategories"
      )
    );
  }

  /* =========================================================
     CATEGORY
  ========================================================== */

  function renderCategoryGrid(container) {
    container.innerHTML = "";

    CATEGORIES.forEach(function (category) {
      const total =
        DEALS.filter(function (deal) {
          return (
            deal.category ===
            category.id
          );
        }).length;

      if (!total && container.id === 'homeCategories') return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "category-card";

      button.innerHTML = `
        <span class="category-name">
          ${escapeHTML(
            category[state.lang] ||
            category.fr
          )}
        </span>

        <span class="category-count">
          ${total}
          ${
            t(total === 1 ? "offre" : "offres")
          }
        </span>
      `;

      const representative=DEALS.find(deal=>deal.category===category.id&&deal.imageUrl);
      if(representative){const image=document.createElement('img');image.src=representative.imageUrl;image.alt='';image.width=120;image.height=120;image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';image.onerror=()=>image.remove();button.prepend(image);}
      button.addEventListener(
        "click",
        function () {
          state.filters.category =
            category.id;

          state.filters.search = "";

          document.getElementById(
            "categoryFilter"
          ).value = category.id;

          document.getElementById(
            "exploreSearch"
          ).value = "";

          state.visibleDeals =
            DEALS_PER_PAGE;

          updateHash("explore");
        }
      );

      container.appendChild(button);
    });
  }

  function renderCategories() {
    renderCategoryGrid(
      document.getElementById(
        "allCategories"
      )
    );
  }

  /* =========================================================
     FILTER OPTIONS
  ========================================================== */

  function populateFilters() {
    const categorySelect =
      document.getElementById(
        "categoryFilter"
      );

    const storeSelect =
      document.getElementById(
        "storeFilter"
      );

    const alertSelect =
      document.getElementById(
        "alertProduct"
      );

    categorySelect.innerHTML = `
      <option value="">
        ${
          t("Toutes les catégories")
        }
      </option>
    `;

    CATEGORIES.forEach(function (category) {
      const option =
        document.createElement("option");

      option.value = category.id;

      option.textContent =
        category[state.lang] ||
        category.fr;

      categorySelect.appendChild(option);
    });

    const stores =
      Array.from(
        new Set(
          DEALS.map(function (deal) {
            return deal.store;
          })
        )
      ).sort();

    storeSelect.innerHTML = `
      <option value="">
        ${
          t("Tous les vendeurs")
        }
      </option>
    `;

    stores.forEach(function (store) {
      const option =
        document.createElement("option");

      option.value = store;
      option.textContent = store;

      storeSelect.appendChild(option);
    });

    alertSelect.innerHTML = `
      <option value="">
        ${
          t("Sélectionner un produit")
        }
      </option>
    `;

    DEALS.forEach(function (deal) {
      const option =
        document.createElement("option");

      option.value = deal.id;

      option.textContent =
        deal.name +
        " — " +
        money(deal.price, deal.currency);

      alertSelect.appendChild(option);
    });

    syncFilterElements();
  }

  function syncFilterElements() {
    document.getElementById("currencyFilter").value = state.filters.currency;
    document.getElementById(
      "exploreSearch"
    ).value =
      state.filters.search;

    document.getElementById(
      "categoryFilter"
    ).value =
      state.filters.category;

    document.getElementById(
      "minPriceFilter"
    ).value =
      state.filters.minPrice;

    document.getElementById(
      "maxPriceFilter"
    ).value =
      state.filters.maxPrice;

    document.getElementById(
      "discountFilter"
    ).value =
      state.filters.discount;

    document.getElementById(
      "storeFilter"
    ).value =
      state.filters.store;

    document.getElementById(
      "scoreFilter"
    ).value =
      state.filters.score;

    document.getElementById(
      "sortDeals"
    ).value =
      state.filters.sort;
  }

  /* =========================================================
     EXPLORE
  ========================================================== */

  function filteredDeals() {
    const search =
      state.filters.search
        .trim()
        .toLowerCase();

    const minimum =
      Number(
        state.filters.minPrice
      ) || 0;

    const maximum =
      state.filters.maxPrice === ""
        ? Infinity
        : Number(
            state.filters.maxPrice
          );

    const minDiscount =
      Number(
        state.filters.discount
      );

    const minScore =
      Number(
        state.filters.score
      );

    let list =
      DEALS.filter(function (deal) {
        if (deal.currency !== state.filters.currency) return false;
        if (
          state.filters.category &&
          deal.category !==
            state.filters.category
        ) {
          return false;
        }

        if (
          state.filters.store &&
          deal.store !==
            state.filters.store
        ) {
          return false;
        }

        if (
          deal.price < minimum ||
          deal.price > maximum
        ) {
          return false;
        }

        if (
          discount(deal) <
          minDiscount
        ) {
          return false;
        }

        if (
          deal.score <
          minScore
        ) {
          return false;
        }

        if (search && !universal.relevance({...deal,category:categoryName(deal.category)},search)) return false;

        return true;
      });

    if(search && !['price-asc','price-desc','discount'].includes(state.filters.sort))return universal.rank(list,search,market.country);

    if (
      state.filters.sort ===
      "price-asc"
    ) {
      list.sort(function (a, b) {
        return a.price - b.price;
      });
    } else if (
      state.filters.sort ===
      "price-desc"
    ) {
      list.sort(function (a, b) {
        return b.price - a.price;
      });
    } else if (
      state.filters.sort ===
      "discount"
    ) {
      list.sort(function (a, b) {
        return (
          discount(b) -
          discount(a)
        );
      });
    } else if (
      state.filters.sort ===
      "recent"
    ) {
      list.sort(function (a, b) {
        return (
          new Date(b.addedAt) -
          new Date(a.addedAt)
        );
      });
    } else {
      list.sort(function (a, b) {
        return b.score - a.score;
      });
    }

    return list;
  }

  function renderExplore() {
    const grid =
      document.getElementById(
        "exploreDeals"
      );

    const empty =
      document.getElementById(
        "exploreEmpty"
      );

    const error =
      document.getElementById(
        "exploreError"
      );

    const loadMore =
      document.getElementById(
        "loadMoreWrap"
      );

    try {
      error.hidden = true;
      grid.innerHTML = "";

      const list =
        filteredDeals();

      document.getElementById(
        "resultCount"
      ).textContent =
        list.length +
        " " +
        (
          t(list.length === 1 ? "offre" : "offres")
        );

      if (!list.length) {
        empty.hidden = false;
        loadMore.hidden = true;
        return;
      }

      empty.hidden = true;

      list
        .slice(
          0,
          state.visibleDeals
        )
        .forEach(function (deal) {
          grid.appendChild(
            buildProductCard(deal)
          );
        });

      bindProductEvents(grid);

      loadMore.hidden =
        state.visibleDeals >=
        list.length;
    } catch (err) {
      console.error(err);

      grid.innerHTML = "";
      empty.hidden = true;
      loadMore.hidden = true;
      error.hidden = false;
    }
  }

  function resetFilters() {
    currencyChosen = false;
    state.filters = {
      currency: catalogueCurrency(),
      search: "",
      category: "",
      minPrice: "",
      maxPrice: "",
      discount: "0",
      store: "",
      score: "0",
      sort: "score"
    };

    state.visibleDeals =
      DEALS_PER_PAGE;

    syncFilterElements();
    renderExplore();
  }

  [
    "exploreSearch",
    "minPriceFilter",
    "maxPriceFilter"
  ].forEach(function (id) {
    document
      .getElementById(id)
      .addEventListener(
        "input",
        function () {
          state.filters.search =
            document.getElementById(
              "exploreSearch"
            ).value;

          state.filters.minPrice =
            document.getElementById(
              "minPriceFilter"
            ).value;

          state.filters.maxPrice =
            document.getElementById(
              "maxPriceFilter"
            ).value;

          state.visibleDeals =
            DEALS_PER_PAGE;

          renderExplore();
        }
      );
  });

  [
    "categoryFilter",
    "discountFilter",
    "storeFilter",
    "scoreFilter",
    "sortDeals"
  ].forEach(function (id) {
    document
      .getElementById(id)
      .addEventListener(
        "change",
        function () {
          state.filters.category =
            document.getElementById(
              "categoryFilter"
            ).value;

          state.filters.discount =
            document.getElementById(
              "discountFilter"
            ).value;

          state.filters.store =
            document.getElementById(
              "storeFilter"
            ).value;

          state.filters.score =
            document.getElementById(
              "scoreFilter"
            ).value;

          state.filters.sort =
            document.getElementById(
              "sortDeals"
            ).value;

          state.visibleDeals =
            DEALS_PER_PAGE;

          renderExplore();
        }
      );
  });

  document
    .getElementById(
      "resetFilters"
    )
    .addEventListener(
      "click",
      resetFilters
    );

  document
    .getElementById(
      "emptyResetFilters"
    )
    .addEventListener(
      "click",
      resetFilters
    );

  document
    .getElementById(
      "retryDeals"
    )
    .addEventListener(
      "click",
      renderExplore
    );

  document
    .getElementById(
      "loadMoreDeals"
    )
    .addEventListener(
      "click",
      function () {
        state.visibleDeals +=
          DEALS_PER_PAGE;

        renderExplore();
      }
    );

  function searchVisitor() {
    try {let id=sessionStorage.getItem('dealbot_click_session');if(!id){id=crypto.randomUUID();sessionStorage.setItem('dealbot_click_session',id);}return id;}catch{return null;}
  }
  async function discoverSearch(value,status,onResults) {
    const parsed=universal.parse(value),key=market.country+'|'+parsed.normalized;
    if(parsed.normalized.length<3)return;
    lastSearchKey=key;
    const telemetry=universal.telemetryQuery(value),visitor=searchVisitor();
    if(telemetry && visitor && navigator.doNotTrack!=='1' && typeof api.demand==='function' && !searchTickets.has(key)) {
      searchTickets.set(key,null);
      api.demand(telemetry,market.country,visitor).then(r=>{if(r.ticket)searchTickets.set(key,r.ticket);}).catch(()=>searchTickets.delete(key));
    }
    if(typeof api.search!=='function')return;
    const cached=searchCache.get(key);
    if(cached && Date.now()-cached.at<120000){status.textContent=cached.message;return;}
    status.textContent=t("Recherche dans l’index DealBot…");
    try {
      const result=await Promise.race([api.search(parsed.normalized,market.country),new Promise((_,reject)=>setTimeout(()=>reject(Error('search_timeout')),4000))]);
      if(lastSearchKey!==key)return;
      for(const offer of result.offers||[]) {
        if(!offer.published)continue;
        const existing=ALL_MARKET_DEALS.find(d=>d.id===offer.id);
        if(existing)Object.assign(existing,offer);else if(ALL_MARKET_DEALS.length<10000)ALL_MARKET_DEALS.push(offer);
      }
      DEALS=ALL_MARKET_DEALS.filter(d=>commerce.available(d,market.country));
      const count=universal.rank(DEALS,parsed.normalized,market.country).length;
      const message=count<3?t("Couverture limitée. La collecte autorisée est quotidienne ; aucune recherche web immédiate n’est disponible."):t("Résultats actualisés depuis l’index DealBot.");
      status.textContent=message;searchCache.set(key,{at:Date.now(),message});if(searchCache.size>50)searchCache.delete(searchCache.keys().next().value);
      onResults?.();
    }catch{if(lastSearchKey===key)status.textContent=t("Index indisponible : les résultats locaux restent utilisables.");}
  }

  // Local suggestions use the already-loaded public catalogue; no keystroke requests.
  function bindInstantSearch(input) {
    const host=input.parentElement;
    host.classList.add('search-host');
    const list=document.createElement('div');list.className='instant-results';list.id=input.id+'-results';list.hidden=true;
    list.setAttribute('role','listbox');list.setAttribute('aria-label',t("Explorer les offres"));host.appendChild(list);
    input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',list.id);input.setAttribute('aria-expanded','false');
    const status=document.createElement('p');status.className='search-discovery-status';status.setAttribute('role','status');status.id=input.id+'-status';host.after(status);
    let timer, discoveryTimer, matches=[], active=-1;
    const fold=value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    function close() {clearTimeout(timer);clearTimeout(discoveryTimer);list.hidden=true;active=-1;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');}
    function choose(index) {const deal=matches[index];if(!deal)return;discoverSearch(input.value,status);close();openDeal(deal.id);}
    function render() {
      const words=fold(input.value.trim()).split(/\s+/).filter(Boolean);
      if (!words.length) {close();return;}
      matches=universal.rank(DEALS.map(d=>({...d,category:categoryName(d.category)})),input.value,market.country).slice(0,6);
      active=-1;input.removeAttribute('aria-activedescendant');list.replaceChildren();
      matches.forEach((deal,index)=>{
        const option=document.createElement('button');option.type='button';option.className='instant-result';option.id=list.id+'-'+index;
        option.setAttribute('role','option');option.setAttribute('aria-selected','false');
        if(deal.imageUrl){const image=document.createElement('img');image.src=deal.imageUrl;image.alt='';image.width=64;image.height=64;image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';image.onerror=()=>image.remove();option.appendChild(image);}
        const copy=document.createElement('span'),name=document.createElement('strong'),store=document.createElement('small'),price=document.createElement('b');
        name.textContent=deal.name;store.textContent=deal.store;price.textContent=money(deal.price,deal.currency);copy.append(name,store);option.append(copy,price);
        option.addEventListener('click',()=>choose(index));list.appendChild(option);
      });
      if(!matches.length){const empty=document.createElement('p');empty.textContent=t("Aucune offre trouvée.");list.appendChild(empty);}
      list.hidden=false;input.setAttribute('aria-expanded','true');
    }
    input.addEventListener('input',()=>{clearTimeout(timer);clearTimeout(discoveryTimer);lastSearchKey=market.country+'|'+universal.parse(input.value).normalized;status.textContent='';timer=setTimeout(render,80);const value=input.value;discoveryTimer=setTimeout(()=>discoverSearch(value,status,()=>{if(input.value===value&&document.activeElement===input&&active<0)render();if(input.id==='exploreSearch')renderExplore();}),900);});
    input.addEventListener('focus',()=>{if(input.value.trim())render();});
    input.addEventListener('keydown',event=>{
      if(event.key==='Escape'){close();return;}
      if(list.hidden)return;
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();if(!matches.length)return;
        active=(active+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length;
        [...list.children].forEach((el,i)=>el.setAttribute('aria-selected',String(i===active)));
        input.setAttribute('aria-activedescendant',list.children[active].id);
        list.children[active].scrollIntoView?.({block:'nearest'});
      } else if(event.key==='Enter'&&active>=0){event.preventDefault();event.stopImmediatePropagation();choose(active);}
    },true);
    document.addEventListener('click',event=>{if(!host.contains(event.target))close();});
    host.addEventListener('focusout',event=>{if(!host.contains(event.relatedTarget))close();});
    window.addEventListener('hashchange',close);
  }
  bindInstantSearch(document.getElementById('heroSearch'));
  bindInstantSearch(document.getElementById('exploreSearch'));

  /* =========================================================
     HERO SEARCH
  ========================================================== */

  function heroSearch() {
    const searchInput=document.getElementById('heroSearch');
    discoverSearch(searchInput.value,document.getElementById('heroSearch-status'));
    const input =
      document.getElementById(
        "heroSearch"
      );

    state.filters.search =
      input.value.trim();

    state.filters.category = "";

    state.visibleDeals =
      DEALS_PER_PAGE;

    populateFilters();

    updateHash("explore");
  }

  document
    .getElementById(
      "heroSearchButton"
    )
    .addEventListener(
      "click",
      heroSearch
    );

  document
    .getElementById(
      "heroSearch"
    )
    .addEventListener(
      "keydown",
      function (event) {
        if (event.key === "Enter") {
          heroSearch();
        }
      }
    );

  document
    .querySelectorAll(
      "[data-search]"
    )
    .forEach(function (button) {
      button.addEventListener(
        "click",
        function () {
          const value =
            button.getAttribute(
              "data-search"
            );

          document.getElementById(
            "heroSearch"
          ).value = value;

          heroSearch();
        }
      );
    });

  /* =========================================================
     DEAL DETAIL
  ========================================================== */

  function openDeal(id) {
    const deal = getDeal(id);

    if (!deal) {
      showToast(
        t("Cette offre n'existe plus.")
      );

      return;
    }

    state.currentDealId = id;

    window.location.hash =
      "deal-" + id;
  }

  function renderDealDetail() {
    const deal =
      getDeal(
        state.currentDealId
      );

    const container =
      document.getElementById(
        "dealDetail"
      );

    if (!deal) {
      container.innerHTML = `
        <div class="state-box">
          <h3>
            ${t("Offre introuvable")}
          </h3>

          <p>
            ${t("Cette offre n'est plus disponible.")}
          </p>

          <button
            type="button"
            class="btn"
            id="dealMissingBack"
          >
            ${t("Explorer les offres")}
          </button>
        </div>
      `;

      document
        .getElementById(
          "dealMissingBack"
        )
        .addEventListener(
          "click",
          function () {
            updateHash("explore");
          }
        );

      return;
    }

    const dealDiscount =
      discount(deal);

    const quality =
      scoreQuality(
        deal.score
      );

    const saved =
      state.favorites.includes(
        deal.id
      );

    container.innerHTML = `
      <div class="deal-visual">

        ${
          dealDiscount > 0
            ? `<span class="discount-tag">
                 -${dealDiscount}%
               </span>`
            : ""
        }

        <span class="deal-visual-mark">
          ${escapeHTML(
            deal.name
              .split(" ")
              .slice(0, 2)
              .map(function (word) {
                return word[0];
              })
              .join("")
              .toUpperCase()
          )}
        </span>

      </div>

      <div class="deal-info">

        <span class="product-cat">
          ${escapeHTML(
            categoryName(
              deal.category
            )
          )}
        </span>

        <h1>
          ${escapeHTML(
            deal.name
          )}
        </h1>

        <div class="deal-store">
          ${
            t("Vendeur : ")
          }
          ${escapeHTML(
            deal.store
          )}
        </div>

        <div class="deal-price">

          <span class="deal-price-current">
            ${money(deal.price, deal.currency)}
          </span>

          ${
            deal.oldPrice >
            deal.price
              ? `<span class="deal-price-old">
                   ${money(deal.oldPrice, deal.currency)}
                 </span>`
              : ""
          }

        </div>

        <div class="score-row">

          <span
            class="quality-tag ${quality.className}"
          >
            ${escapeHTML(
              quality.label
            )}
          </span>

          <span class="score-pill">
            DealBot
            ${deal.score}/100
          </span>

        </div>

        <p class="deal-description">
          ${escapeHTML(
            deal.description
          )}
        </p>

        <div class="deal-facts">

          <div class="deal-fact">
            <span>
              ${
                t("Prix actuel")
              }
            </span>

            <strong>
              ${money(deal.price, deal.currency)}
            </strong>
          </div>

          <div class="deal-fact">
            <span>
              ${
                t("Prix de référence affiché")
              }
            </span>

            <strong>
              ${money(deal.oldPrice, deal.currency)}
            </strong>
          </div>

          <div class="deal-fact">
            <span>
              ${
                t("Réduction")
              }
            </span>

            <strong>
              ${dealDiscount}%
            </strong>
          </div>

          <div class="deal-fact">
            <span>
              DealBot Score
            </span>

            <strong>
              ${deal.score}/100
            </strong>
          </div>

          <div class="deal-fact">
            <span>
              ${
                t("Disponibilité")
              }
            </span>

            <strong>
              ${availabilityText(
                deal.availability
              )}
            </strong>
          </div>

        </div>

        <div class="deal-detail-actions">

          <button
            type="button"
            class="btn"
            id="dealMerchantButton"
            ${
              deal.availability ===
              "outofstock"
                ? "disabled"
                : ""
            }
          >
            ${
              t("Voir chez le vendeur")
            }
          </button>

          <button
            type="button"
            class="btn ghost"
            id="dealSaveButton"
          >
            ${
              saved
                ? t("Enregistré")
                : t("Enregistrer")
            }
          </button>

          <button
            type="button"
            class="btn ghost"
            id="dealAlertButton"
          >
            ${
              t("Alerte de prix")
            }
          </button>

        </div>

        <p
          style="
            margin-top:14px;
            color:var(--ink-soft);
            font-size:.75rem;
          "
        >
          ${
            t("Le prix et la disponibilité doivent être vérifiés sur le site du vendeur avant l'achat.")
          }
        </p>

      </div>
    `;

    if (deal.imageUrl) {
      const image=document.createElement('img');image.src=deal.imageUrl;image.alt=deal.name;
      image.width=800;image.height=800;image.decoding='async';image.referrerPolicy='no-referrer';
      const visual=container.querySelector('.deal-visual'), mark=visual.querySelector('.deal-visual-mark');
      mark.hidden=true;image.onerror=()=>{image.remove();mark.hidden=false;};visual.appendChild(image);
    }
    const provenance=document.createElement('p');provenance.className='offer-provenance';provenance.textContent=(deal.affiliateOverride?t("Lien affilié"):t("Lien non affilié"))+(deal.affiliateNetwork?' · '+deal.affiliateNetwork:'')+(deal.lastCheckedAt?' · '+t("Actualisé le")+' '+new Date(deal.lastCheckedAt).toLocaleString(state.lang):'');container.append(provenance);
    const offers=commerce.equivalents(deal,ALL_MARKET_DEALS,market.country);
    const comparison=document.createElement('section');comparison.className='merchant-offers state-box';
    const heading=document.createElement('h3');heading.textContent=t("Même produit, même variante");comparison.append(heading);
    if(new Set(offers.map(o=>o.merchantId)).size<2){comparison.append(t("Aucune seconde offre marchande vérifiée pour cette variante."));}
    else commerce.compare(deal,offers,market.country,market.currency||deal.currency,exchange).rows.forEach(result=>{
      const offer=result.offer,row=document.createElement('div');row.className='merchant-offer';
      const text=document.createElement('span');
      text.textContent=offer.store+' · '+money(offer.price,offer.currency)+' · '+(result.shipping===null?t("Livraison à confirmer chez le marchand."):t("Livraison")+' '+nativeMoney(result.shipping,market.currency||deal.currency))+' · '+(result.total===null?t("Coût total inconnu"):t("Total")+' '+(result.estimated?'≈ ':'')+nativeMoney(result.total,market.currency||deal.currency))+' · '+(offer.affiliateOverride?t("Lien affilié"):t("Lien non affilié"));
      const button=document.createElement('button');button.type='button';button.className='btn ghost small';button.textContent=t("Voir l'offre");button.addEventListener('click',()=>goToMerchant(offer));
      const details=document.createElement('button');details.type='button';details.className='btn ghost small';details.textContent=t("Historique des prix");details.addEventListener('click',()=>openDeal(offer.id));
      row.append(text,button,details);comparison.append(row);
    });container.append(comparison);
    const history = document.createElement('div'); history.className='state-box'; history.textContent=t("Chargement de l’historique…"); container.appendChild(history);
    api.history(deal.id).then(rows=> {
      history.replaceChildren();
      const title=document.createElement('h3'); title.textContent=t("Historique des prix"); history.appendChild(title);
      if (!rows.length) { history.append(t("Aucun historique disponible.")); return; }
      const list=document.createElement('ul'); list.className='price-history-list';
      rows.forEach(row=> { const item=document.createElement('li'); item.textContent=new Date(row.recorded_at).toLocaleDateString(state.lang==='en'?'en-GB':'fr-FR')+' — '+nativeMoney(row.price,row.currency); list.appendChild(item); });
      const points=rows.filter(row=>row.currency===deal.currency&&Number.isFinite(Number(row.price))&&Number(row.price)>0&&Number.isFinite(Date.parse(row.recorded_at))).sort((a,b)=>Date.parse(a.recorded_at)-Date.parse(b.recorded_at));
      if(points.length>1){
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.classList.add('price-history-chart');svg.setAttribute('viewBox','0 0 700 180');svg.setAttribute('role','img');svg.setAttribute('aria-label',t("Historique des prix"));
        const prices=points.map(point=>Number(point.price)),min=Math.min(...prices),max=Math.max(...prices),first=Date.parse(points[0].recorded_at),last=Date.parse(points.at(-1).recorded_at);
        const coords=points.map(point=>[24+(Date.parse(point.recorded_at)-first)/Math.max(1,last-first)*652,max===min?90:150-(Number(point.price)-min)/(max-min)*120]);
        const path=document.createElementNS(ns,'path');path.setAttribute('d',coords.map(([x,y],index)=>index?'H'+x+'V'+y:'M'+x+','+y).join(' '));path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','2');svg.appendChild(path);
        coords.forEach(([x,y],index)=>{const dot=document.createElementNS(ns,'circle');dot.setAttribute('cx',x);dot.setAttribute('cy',y);dot.setAttribute('r','4');dot.setAttribute('fill','currentColor');const label=document.createElementNS(ns,'title');label.textContent=nativeMoney(points[index].price,deal.currency)+' · '+new Date(points[index].recorded_at).toLocaleDateString(state.lang);dot.appendChild(label);svg.appendChild(dot);});
        [[max,16],[min,176]].forEach(([value,y])=>{const label=document.createElementNS(ns,'text');label.setAttribute('x','24');label.setAttribute('y',y);label.setAttribute('fill','currentColor');label.setAttribute('font-size','12');label.textContent=nativeMoney(value,deal.currency);svg.appendChild(label);});
        history.appendChild(svg);
      }
      history.appendChild(list);
    }).catch(()=>{history.textContent=t("Historique indisponible. Réessayez plus tard.");});
    document
      .getElementById(
        "dealSaveButton"
      )
      .addEventListener(
        "click",
        function () {
          toggleFavorite(
            deal.id
          );

          renderDealDetail();
        }
      );

    document
      .getElementById(
        "dealAlertButton"
      )
      .addEventListener(
        "click",
        function () {
          openAlertForDeal(
            deal.id
          );
        }
      );

    document
      .getElementById(
        "dealMerchantButton"
      )
      .addEventListener(
        "click",
        function () {
          goToMerchant(deal);
        }
      );
  }

  async function goToMerchant(deal) {
    if (!deal.affiliateUrl) { showToast(t("Lien marchand indisponible.")); return; }
    try {
      let session = sessionStorage.getItem('dealbot_click_session');
      if (!session) { session = crypto.randomUUID(); sessionStorage.setItem('dealbot_click_session',session); }
      const page = document.querySelector('[data-page-section].active')?.dataset.pageSection || 'deal';
      const source = ['home','explore','deal','compare','favorites','intelligence'].includes(page) ? page : 'deal';
      const url = window.DealBotBackend.safeUrl(await api.track(deal.id,session,source));
      if (!url) throw new Error('Invalid destination');
      const ticket=searchTickets.get(lastSearchKey);
      if(ticket && typeof api.demandClick==='function')await Promise.race([api.demandClick(ticket,deal.id).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,500))]);
      window.location.assign(url);
    } catch (error) { showToast(t("Impossible d’ouvrir le marchand. Réessayez.")); }
  }

  document
    .getElementById(
      "backFromDeal"
    )
    .addEventListener(
      "click",
      function () {
        updateHash("explore");
      }
    );

  /* =========================================================
     COMPARE
  ========================================================== */

  function toggleCompare(id) {
    if (!requireAccount()) return false;
    const selected = DEALS.filter(d=>state.compare.includes(d.id));
    if (!state.compare.includes(id) && selected.some(d=>d.currency !== getDeal(id)?.currency)) { showToast(t("Comparez des offres dans la même devise.")); return false; }
    const index =
      state.compare.indexOf(id);

    if (index !== -1) {
      state.compare.splice(
        index,
        1
      );

      saveState();

      refreshCurrentPage();

      return true;
    }

    if (
      state.compare.length >=
      MAX_COMPARE
    ) {
      showToast(
        t("Vous pouvez comparer 4 offres au maximum.")
      );

      return false;
    }

    state.compare.push(id);

    saveState();

    refreshCurrentPage();

    return true;
  }

  let comparisonVisible = 24;
  function renderComparePicker() {
    const container =
      document.getElementById(
        "comparePicker"
      );

    const empty =
      document.getElementById(
        "compareEmpty"
      );

    container.innerHTML = "";

    if (!DEALS.length && !state.compare.length) {
      empty.hidden = false;
      updateCompareBar();
      return;
    }

    empty.hidden = true;

    const comparisonDeals=DEALS.filter((deal,index)=>index<comparisonVisible||state.compare.includes(deal.id));
    comparisonDeals.forEach(function (deal) {
      const selected =
        state.compare.includes(
          deal.id
        );

      const card =
        document.createElement(
          "article"
        );

      card.className =
        "compare-pick-card" +
        (
          selected
            ? " selected"
            : ""
        );

      card.innerHTML = `
        <span class="product-cat">
          ${escapeHTML(
            categoryName(
              deal.category
            )
          )}
        </span>

        <strong>
          ${escapeHTML(
            deal.name
          )}
        </strong>

        <span class="product-store">
          ${escapeHTML(
            deal.store
          )}
        </span>

        <span
          style="
            font-family:var(--font-mono);
          "
        >
          ${money(deal.price, deal.currency)}
        </span>

        <label class="compare-check">

          <input
            type="checkbox"
            ${selected ? "checked" : ""}
          >

          ${
            selected
              ? t("Sélectionné")
              : t("Comparer")
          }

        </label>
      `;

      if(deal.imageUrl){const image=document.createElement('img');image.src=deal.imageUrl;image.alt=deal.name;image.width=240;image.height=180;image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';image.onerror=()=>image.remove();card.prepend(image);}
      card
        .querySelector("input")
        .addEventListener(
          "change",
          function (event) {
            const success =
              toggleCompare(
                deal.id
              );

            if (!success) {
              event.target.checked =
                false;
            }
          }
        );

      container.appendChild(card);
    });

    state.compare.filter(id => !getDeal(id)).forEach(id => {
      container.appendChild(unavailableSelection(() => toggleCompare(id)));
    });
    if(comparisonVisible<DEALS.length){const more=document.createElement('button');more.type='button';more.className='btn ghost compare-load-more';more.textContent=t("Voir plus d’offres");more.addEventListener('click',()=>{comparisonVisible+=24;renderComparePicker();});container.appendChild(more);}
    updateCompareBar();
    if (!document.getElementById('compareResults').hidden) renderCompareResults();
  }

  function updateCompareBar() {
    const count =
      state.compare.length;

    document.getElementById(
      "compareCount"
    ).textContent =
      count +
      " / " +
      MAX_COMPARE +
      " " +
      (
        t(count > 1 ? "sélectionnées" : "sélectionnée")
      );

    document.getElementById(
      "runCompare"
    ).disabled =
      !validComparison();

    if (!validComparison()) {
      document.getElementById(
        "compareResults"
      ).hidden = true;
    }
  }

  function validComparison() {
    const selected = DEALS.filter(deal => state.compare.includes(deal.id));
    return selected.length >= 2 && selected.length === state.compare.length
      && selected.every(deal => deal.currency === selected[0].currency);
  }

  function renderCompareResults() {
    const selected =
      DEALS.filter(
        function (deal) {
          return state.compare.includes(
            deal.id
          );
        }
      );

    if (
      !validComparison()
    ) {
      document.getElementById('compareResults').hidden = true;
      return;
    }

    const container =
      document.getElementById(
        "compareResults"
      );

    function row(label, render) {
      return `
        <tr>

          <th>
            ${escapeHTML(label)}
          </th>

          ${selected
            .map(function (deal) {
              return `
                <td>
                  ${render(deal)}
                </td>
              `;
            })
            .join("")}

        </tr>
      `;
    }

    container.innerHTML = `
      <table class="compare-table">

        <thead>
          <tr>

            <th>
              ${
                t("Critère")
              }
            </th>

            ${selected
              .map(function (deal) {
                return `
                  <th>
                    ${window.DealBotBackend.safeUrl(deal.imageUrl) ? `<img class="compare-product-image" src="${escapeHTML(window.DealBotBackend.safeUrl(deal.imageUrl))}" alt="" loading="lazy" referrerpolicy="no-referrer" width="240" height="180">` : ''}
                    ${escapeHTML(
                      deal.name
                    )}
                  </th>
                `;
              })
              .join("")}

          </tr>
        </thead>

        <tbody>

          ${row(
            t("Prix"),
            function (deal) {
              return money(deal.price, deal.currency);
            }
          )}

          ${row(
            t("Ancien prix"),
            function (deal) {
              return deal.oldPrice > 0 ? money(deal.oldPrice, deal.currency) : '—';
            }
          )}

          ${row(
            t("Réduction"),
            function (deal) {
              return (
                discount(deal) +
                "%"
              );
            }
          )}

          ${row(
            t("Vendeur"),
            function (deal) {
              return escapeHTML(
                deal.store
              );
            }
          )}

          ${row(
            "DealBot Score",
            function (deal) {
              return (
                deal.score +
                "/100"
              );
            }
          )}

          ${row(
            t("Disponibilité"),
            function (deal) {
              return availabilityText(
                deal.availability
              );
            }
          )}

        </tbody>

      </table>
    `;

    container.hidden = false;
  }

  document
    .getElementById(
      "runCompare"
    )
    .addEventListener(
      "click",
      renderCompareResults
    );

  document
    .getElementById(
      "clearCompare"
    )
    .addEventListener(
      "click",
      function () {
        state.compare = [];

        saveState();

        document.getElementById(
          "compareResults"
        ).hidden = true;

        renderComparePicker();
      }
    );

  /* =========================================================
     DEALBOT INTELLIGENCE
  ========================================================== */

  const historyCache=new Map();
  function realHistory(id) {
    const saved=historyCache.get(id);
    if(saved && Date.now()-saved.at<60000)return saved.promise;
    const promise=api.history(id).catch(error=>{historyCache.delete(id);throw error;});
    historyCache.set(id,{promise,at:Date.now()});return promise;
  }
  function priceChart(host,rows,deal) {
    const points=rows.filter(r=>r.currency===deal.currency&&Number.isFinite(Number(r.price))&&Number(r.price)>0&&Number.isFinite(Date.parse(r.recorded_at))).sort((a,b)=>Date.parse(a.recorded_at)-Date.parse(b.recorded_at));
    host.replaceChildren();
    if(points.length<2){host.textContent=t("Historique insuffisant pour une courbe.");return;}
    const values=points.map(r=>Number(r.price)),min=Math.min(...values),max=Math.max(...values),first=Date.parse(points[0].recorded_at),last=Date.parse(points.at(-1).recorded_at);
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 600 210');svg.setAttribute('role','img');svg.setAttribute('aria-label',t("Historique des prix")+' · '+deal.currency);svg.classList.add('price-history-chart');
    const coords=points.map(r=>[70+(Date.parse(r.recorded_at)-first)/Math.max(1,last-first)*510,max===min?95:160-(Number(r.price)-min)/(max-min)*110]);
    const path=document.createElementNS(ns,'path');path.setAttribute('d',coords.map(([x,y],i)=>(i?'H'+x+'V'+y:'M'+x+','+y)).join(' '));path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','3');svg.append(path);
    for(const [label,x,y] of [[nativeMoney(max,deal.currency),8,25],[nativeMoney(min,deal.currency),8,180],[new Date(first).toLocaleDateString(state.lang),70,205],[new Date(last).toLocaleDateString(state.lang),465,205]]){const text=document.createElementNS(ns,'text');text.setAttribute('x',x);text.setAttribute('y',y);text.setAttribute('font-size','12');text.setAttribute('fill','currentColor');text.textContent=label;svg.append(text);}
    const dot=document.createElementNS(ns,'circle');dot.setAttribute('r','5');dot.setAttribute('fill','currentColor');svg.append(dot);
    const slider=document.createElement('input');slider.type='range';slider.min=0;slider.max=points.length-1;slider.value=points.length-1;slider.setAttribute('aria-label',t("Historique des prix"));
    const output=document.createElement('output');output.setAttribute('aria-live','polite');
    function select(){const i=Number(slider.value),r=points[i];dot.setAttribute('cx',coords[i][0]);dot.setAttribute('cy',coords[i][1]);output.textContent=new Date(r.recorded_at).toLocaleString(state.lang)+' · '+nativeMoney(r.price,r.currency);}
    slider.addEventListener('input',select);select();
    const delta=document.createElement('div');delta.className='history-delta';const change=(values.at(-1)/values[0]-1)*100;delta.textContent=(change>0?'↑ ':change<0?'↓ ':'→ ')+Math.abs(change).toFixed(2)+' % · '+t("Sur la période affichée");
    host.append(delta,svg,slider,output);
  }
  function renderIntelligence() {
    loadInterest();
    const grid=document.getElementById('intelligenceGrid');grid.replaceChildren();
    const list=DEALS.slice().sort(interestOrder).slice(0,8);
    document.getElementById('intelligenceEmpty').hidden=!!list.length;
    let coverage=document.getElementById('intelligenceCoverage');
    if(!coverage){coverage=document.createElement('div');coverage.id='intelligenceCoverage';coverage.className='intel-coverage';grid.before(coverage);}
    coverage.replaceChildren();
    const title=document.createElement('strong');title.textContent=t("Catalogue par catégorie · offres disponibles");coverage.append(title);
    const counts=new Map();DEALS.forEach(d=>counts.set(d.category,(counts.get(d.category)||0)+1));
    [...counts].sort((a,b)=>b[1]-a[1]).forEach(([category,count])=>{const item=document.createElement('button');item.type='button';item.className='coverage-item';item.textContent=categoryName(category)+' · '+count;item.addEventListener('click',()=>{state.filters.category=category;document.getElementById('categoryFilter').value=category;updateHash('explore');});coverage.append(item);});
    list.forEach(deal=>{
      const card=document.createElement('article');card.className='intel-card intel-terminal';
      card.innerHTML=`<div class="intel-product"><h3>${escapeHTML(deal.name)}</h3><span>${escapeHTML(deal.store)} · ${escapeHTML(categoryName(deal.category))}</span><strong>${money(deal.price,deal.currency)}</strong><span>${t("Score")} ${deal.score}/100 · ${deal.scoreMethod==='automatic-v1'?t("Automatique"):t("Éditorial")}</span></div><div class="intel-history">${t("Chargement de l’historique…")}</div><button type="button" class="btn ghost small" data-intel-detail="${deal.id}">${t("Voir l'offre")}</button>`;
      const signal=document.createElement('p');signal.className='interest-label';signal.textContent=interestLabel(deal)||t("Aucun signal d’intérêt suffisant");card.querySelector('.intel-product').append(signal);
      if(deal.imageUrl){const img=document.createElement('img');img.src=deal.imageUrl;img.alt=deal.name;img.loading='lazy';img.decoding='async';img.width=320;img.height=240;img.referrerPolicy='no-referrer';card.prepend(img);}
      const method=document.createElement('details');method.className='score-method';const summary=document.createElement('summary');summary.textContent=t("Méthode du score");method.append(summary,deal.scoreMethod==='automatic-v1'?t("Score automatique v1 : réduction (50), stock (20), description/image (10), marchand vérifié (20)."):t("Score éditorial saisi par l’administrateur."));card.append(method);
      card.querySelector('button').addEventListener('click',()=>openDeal(deal.id));grid.append(card);
      const chart=card.querySelector('.intel-history');realHistory(deal.id).then(rows=>priceChart(chart,rows,deal)).catch(()=>{chart.textContent=t("Historique indisponible. Réessayez plus tard.");});
    });
  }

  function indicatorHTML(
    label,
    value
  ) {
    return `
      <div class="indicator">

        <div class="indicator-label">
          <span>
            ${escapeHTML(label)}
          </span>

          <span>
            ${value}
          </span>
        </div>

        <div class="indicator-track">

          <div
            class="indicator-fill"
            style="
              width:${Math.max(
                0,
                Math.min(
                  100,
                  value
                )
              )}%;
            "
          ></div>

        </div>

      </div>
    `;
  }

  /* =========================================================
     PRICE ALERTS
  ========================================================== */

  function openAlertForDeal(id) {
    if (!requireAccount()) return;
    updateHash("alerts");

    setTimeout(function () {
      const select =
        document.getElementById(
          "alertProduct"
        );

      select.value =
        String(id);

      const deal =
        getDeal(id);

      if (deal) {
        document.getElementById(
          "alertPrice"
        ).value =
          Math.max(
            1,
            Math.floor(
              deal.price * 0.9
            )
          );
      }

      document.getElementById(
        "alertPrice"
      ).focus();
    }, 30);
  }

  document
    .getElementById(
      "alertForm"
    )
    .addEventListener(
      "submit",
      function (event) {
        event.preventDefault();
        if (!requireAccount()) return;

        const productId =
          Number(
            document.getElementById(
              "alertProduct"
            ).value
          );

        const targetPrice =
          Number(
            document.getElementById(
              "alertPrice"
            ).value
          );

        const deal =
          getDeal(productId);

        if (
          !deal ||
          !targetPrice ||
          targetPrice <= 0
        ) {
          showToast(
            t("Indiquez un prix valide.")
          );

          return;
        }

        const existing =
          state.alerts.find(
            function (alert) {
              return (
                alert.productId ===
                productId
              );
            }
          );

        if (existing) {
          existing.targetPrice =
            targetPrice;
          existing.currency = deal.currency;
          existing.status = 'active';
        } else {
          state.alerts.push({
            id: Date.now(),
            productId:
              productId,
            targetPrice:
              targetPrice,
            currency: deal.currency
          });
        }

        saveState();

        event.target.reset();

        showToast(
          t("Enregistrement de l’alerte…")
        );

        renderAlerts();
      }
    );

  function renderAlerts() {
    const list =
      document.getElementById(
        "alertList"
      );

    const empty =
      document.getElementById(
        "alertsEmpty"
      );

    list.innerHTML = "";

    if (!state.alerts.length) {
      empty.hidden = false;
      return;
    }

    empty.hidden = true;

    state.alerts.forEach(
      function (alert) {
        const deal =
          getDeal(
            alert.productId
          );

        if (!deal) {
          const item = document.createElement('article'); item.className = 'alert-item';
          const label = document.createElement('span');
          label.textContent = t("Cette offre n’est plus disponible.");
          const button = document.createElement('button'); button.type = 'button'; button.className = 'btn ghost small';
          button.dataset.removeAlert = String(alert.id); button.textContent = t("Supprimer");
          item.append(label, button); list.appendChild(item); return;
        }
        const sameCurrency = !alert.currency || alert.currency === deal.currency;
        const reached = sameCurrency && (alert.status === "triggered" || (deal.price <= alert.targetPrice && ["available","limited"].includes(deal.availability)));

        const item =
          document.createElement(
            "article"
          );

        item.className =
          "alert-item";

        item.innerHTML = `
          <div>

            <strong>
              ${escapeHTML(
                deal.name
              )}
            </strong>

            <div
              style="
                color:var(--ink-soft);
                font-size:.8rem;
                margin-top:3px;
              "
            >
              ${
                t("Objectif")
              }:
              ${nativeMoney(alert.targetPrice, alert.currency || deal.currency)}

              ·

              ${
                t("Actuel")
              }:
              ${money(deal.price, deal.currency)}

              ·

              <strong
                style="
                  color:${
                    reached
                      ? "var(--accent-dark)"
                      : "var(--ink-soft)"
                  };
                "
              >
                ${
                  !sameCurrency
                    ? t("Devise modifiée : actualisez cette alerte")
                    : reached
                    ? t("Seuil atteint")
                    : t("En attente")
                }
              </strong>
            </div>

          </div>

          <button
            type="button"
            class="btn ghost small"
            data-remove-alert="${alert.id}"
          >
            ${
              t("Supprimer")
            }
          </button>
        `;

        list.appendChild(item);
      }
    );

    list
      .querySelectorAll(
        "[data-remove-alert]"
      )
      .forEach(function (button) {
        button.addEventListener(
          "click",
          function () {
            const id =
              Number(
                button.getAttribute(
                  "data-remove-alert"
                )
              );

            state.alerts =
              state.alerts.filter(
                function (alert) {
                  return (
                    alert.id !==
                    id
                  );
                }
              );

            saveState();
            renderAlerts();

            showToast(
              t("Alerte supprimée.")
            );
          }
        );
      });
  }

  /* =========================================================
     ACCOUNT — SUPABASE AUTH
  ========================================================== */

  const loginModal =
    document.getElementById(
      "loginModal"
    );

  const signupModal =
    document.getElementById(
      "signupModal"
    );

  const modalFocus = new WeakMap();
  function openModal(modal) {
    modalFocus.set(modal,document.activeElement);
    queueMicrotask(()=>modal.querySelector('input,button,select,textarea')?.focus());
    modal.classList.add("open");

    document.body.classList.add(
      "modal-open"
    );
  }

  function closeModal(modal) {
    modalFocus.get(modal)?.focus();
    modal.classList.remove("open");

    if (
      !document.querySelector(
        ".modal-overlay.open"
      )
    ) {
      document.body.classList.remove(
        "modal-open"
      );
    }
  }

  document
    .getElementById(
      "openLogin"
    )
    .addEventListener(
      "click",
      function () {
        openModal(loginModal);
      }
    );

  document
    .getElementById(
      "mobileLogin"
    )
    .addEventListener(
      "click",
      function () {
        closeMobileMenu();
        openModal(loginModal);
      }
    );

  document
    .getElementById(
      "openSignup"
    )
    .addEventListener(
      "click",
      function () {
        openModal(signupModal);
      }
    );

  document
    .getElementById(
      "mobileSignup"
    )
    .addEventListener(
      "click",
      function () {
        closeMobileMenu();
        openModal(signupModal);
      }
    );

  document
    .getElementById(
      "switchToSignup"
    )
    .addEventListener(
      "click",
      function () {
        closeModal(loginModal);
        openModal(signupModal);
      }
    );

  document
    .getElementById(
      "switchToLogin"
    )
    .addEventListener(
      "click",
      function () {
        closeModal(signupModal);
        openModal(loginModal);
      }
    );

  document
    .querySelectorAll(
      "[data-close-modal]"
    )
    .forEach(function (button) {
      button.addEventListener(
        "click",
        function () {
          closeModal(
            button.closest(
              ".modal-overlay"
            )
          );
        }
      );
    });

  document
    .querySelectorAll(
      ".modal-overlay"
    )
    .forEach(function (modal) {
      modal.addEventListener(
        "click",
        function (event) {
          if (
            event.target === modal
          ) {
            closeModal(modal);
          }
        }
      );
    });

  document.addEventListener(
    "keydown",
    function (event) {
      if (event.key === "Escape") {
        document
          .querySelectorAll(
            ".modal-overlay.open"
          )
          .forEach(function (modal) {
            closeModal(modal);
          });

        closeMobileMenu();
      }
    }
  );

  function authErrorMessage(error) {
    switch (error?.code) {
      case 'email_not_confirmed': return t("Confirmez votre adresse email avant de vous connecter. Vérifiez aussi les courriers indésirables ou renvoyez le lien de confirmation.");
      case 'invalid_credentials': return t("Adresse email ou mot de passe incorrect.");
      case 'over_email_send_rate_limit':
      case 'over_request_rate_limit': return t("Trop de tentatives. Patientez quelques minutes avant de réessayer.");
      case 'email_address_not_authorized': return t("L’envoi des emails d’inscription est indisponible pour cette adresse. Contactez DealBot.");
      case 'weak_password': return t("Choisissez un mot de passe plus fort, de 12 caractères minimum.");
      case 'user_already_exists':
      case 'email_exists': return t("Ce compte existe déjà. Connectez-vous ou utilisez Mot de passe oublié.");
      case 'otp_expired':
      case 'flow_state_expired': return t("Ce lien a expiré ou a déjà été utilisé. Demandez un nouveau lien.");
      case 'session_expired':
      case 'refresh_token_not_found': return t("Votre session a expiré. Connectez-vous à nouveau.");
      default: return error?.status === 429 ? t("Trop de tentatives. Patientez quelques minutes avant de réessayer.") : t("Connexion impossible. Vérifiez vos identifiants ou réessayez.");
    }
  }
  function authFeedback(kind, message) {
    const el = document.getElementById(kind+'Feedback');
    el.textContent = message; el.hidden = !message;
    if (message) showToast(message);
  }

  for (const kind of ['signup','login']) {
    document.getElementById(kind+'Form').addEventListener('submit',async event=>{
      event.preventDefault();
      const email=document.getElementById(kind+'Email').value.trim();
      const password=document.getElementById(kind+'Password').value;
      if(!email || !password || (kind==='signup' && password.length<12)) {showToast(t("Vérifiez les informations saisies (12 caractères minimum à l’inscription)."));return;}
      const button=event.target.querySelector('[type=submit]');if(button.disabled) return;button.disabled=true;
      authFeedback(kind, '');
      try {
        const result=kind==='signup' ? await db.auth.signUp({email,password,options:{emailRedirectTo:location.origin+location.pathname,data:{full_name:document.getElementById('signupName').value.trim()}}}) : await db.auth.signInWithPassword({email,password});
        if(result.error) throw result.error;
        document.getElementById(kind+'Password').value = '';
        if(result.data.session) {
          closeModal(kind==='signup'?signupModal:loginModal);
          await restoreSession(result.data.session);
          if (personalReady) showToast(t("Connexion réussie."));
        } else {
          document.getElementById('loginEmail').value = email;
          authFeedback(kind, t("Vérifiez votre messagerie et les courriers indésirables pour confirmer votre compte. Si votre compte est déjà confirmé, connectez-vous ou utilisez Mot de passe oublié."));
        }
      } catch(error) {authFeedback(kind, authErrorMessage(error));}
      finally {button.disabled=false;}
    });
  }

  document.getElementById('resendConfirmation').addEventListener('click',async()=>{
    const input=document.getElementById('loginEmail');
    if(!input.value || !input.checkValidity()) {input.focus();authFeedback('login',t("Indiquez votre adresse email."));return;}
    const button=document.getElementById('resendConfirmation');button.disabled=true;
    try {
      const {error}=await db.auth.resend({type:'signup',email:input.value.trim(),options:{emailRedirectTo:location.origin+location.pathname}});
      if(error) throw error;
      authFeedback('login',t("Si votre compte attend une confirmation, un nouveau lien sera envoyé. Vérifiez votre messagerie et les courriers indésirables."));
    } catch(error) {authFeedback('login',authErrorMessage(error));}
    finally {button.disabled=false;}
  });

  async function logout() {
  const { error } = await db.auth.signOut().catch(error=>({error}));

  if (error) {
    console.error(
      "DealBot — Logout error:",
      error
    );

    showToast(
      t("Impossible de se déconnecter.")
    );

    return;
  }

  await restoreSession(null);

  showToast(
    t("Déconnexion réussie.")
  );

  console.log(
    "DealBot — User disconnected"
  );
}
  document
    .getElementById(
      "logoutButton"
    )
    .addEventListener(
      "click",
      logout
    );

  function updateAccountUI() {
  const guest =
    document.getElementById("guestActions");

  const account =
    document.getElementById("accountBox");

  const accountButton =
    document.getElementById("accountButton");

  accountButton.removeAttribute('data-i18n');
  document.getElementById('accountMenu').classList.remove('open');
  accountButton.setAttribute('aria-expanded', 'false');
  document.getElementById('adminAccountLink').hidden = currentProfile?.role !== 'admin';
  document.getElementById('saveStatus').textContent = '';
  if (currentUser) {
    guest.hidden = true;
    account.hidden = false;

    const name = currentProfile?.full_name || currentUser.user_metadata?.full_name ||
      currentUser.email?.split('@')[0] || t("Mon compte");
    accountButton.replaceChildren();
    const avatar = document.createElement('span');
    avatar.className = 'account-avatar'; avatar.setAttribute('aria-hidden', 'true');
    const initials = name.trim().split(/\s+/).filter(Boolean).slice(0,2).map(word => Array.from(word)[0]).join('').toUpperCase();
    avatar.textContent = initials;
    const photo = currentProfile?.avatar_url || currentUser.user_metadata?.avatar_url;
    const safePhoto = window.DealBotBackend.safeUrl(photo);
    if (safePhoto) {
      const image = document.createElement('img'); image.alt = ''; image.width = 32; image.height = 32;
      image.referrerPolicy = 'no-referrer'; image.decoding = 'async';
      image.onerror = () => { avatar.textContent = initials; };
      image.src = safePhoto; avatar.replaceChildren(image);
    }
    const label = document.createElement('span'); label.className = 'account-label'; label.textContent = name;
    accountButton.append(avatar, label);
    accountButton.setAttribute('aria-label', name);
    accountButton.setAttribute('aria-controls', 'accountMenu');
  } else {
    guest.hidden = false;
    account.hidden = true;

    accountButton.textContent =
      t("Mon compte");
  }
}

const accountButton =
    document.getElementById(
      "accountButton"
    );

  const accountMenu =
    document.getElementById(
      "accountMenu"
    );

  function closeAccountMenu(restoreFocus = false) {
    accountMenu.classList.remove('open');
    accountButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) accountButton.focus();
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && accountMenu.classList.contains('open')) closeAccountMenu(true);
  });
  accountMenu.addEventListener('click', event => { if (event.target.closest('a,button')) closeAccountMenu(); });
  document.getElementById('accountBox').addEventListener('focusout', event => {
    if (!event.currentTarget.contains(event.relatedTarget)) closeAccountMenu();
  });

  accountButton.addEventListener(
    "click",
    function () {
      const opened =
        accountMenu.classList.toggle(
          "open"
        );

      accountButton.setAttribute(
        "aria-expanded",
        String(opened)
      );
    }
  );

  document.addEventListener(
    "click",
    function (event) {
      const accountBox =
        document.getElementById(
          "accountBox"
        );

      if (
        accountBox &&
        !accountBox.contains(
          event.target
        )
      ) {
        accountMenu.classList.remove(
          "open"
        );

        accountButton.setAttribute(
          "aria-expanded",
          "false"
        );
      }
    }
  );

  function renderProfile() {
  document.getElementById("profileForm").hidden=!currentUser;
  document.getElementById("editProfileName").value=currentProfile?.full_name || "";
  document.getElementById(
    "profileName"
  ).textContent =
    currentProfile?.full_name ||
    currentUser?.email ||
    "—";

  document.getElementById(
    "profileEmail"
  ).textContent =
    currentUser?.email ||
    "—";

  document.getElementById(
    "profileFavorites"
  ).textContent =
    state.favorites.length;

  document.getElementById(
    "profileAlerts"
  ).textContent =
    state.alerts.length;
}

  /* =========================================================
     CONTACT
  ========================================================== */

  document.getElementById('contactForm').addEventListener('submit', async event => {
    event.preventDefault(); if (!requireAccount()) return;
    const button=event.target.querySelector('[type=submit]'); button.disabled=true;
    try {
      await apiChecked(db.from('contact_messages').insert({user_id:currentUser.id,
        name:document.getElementById('contactName').value.trim(),email:document.getElementById('contactEmail').value.trim(),
        message:document.getElementById('contactMessage').value.trim()}));
      event.target.reset(); showToast(t("Message reçu. Il est disponible pour l’administrateur."));
    } catch(error) { showToast(t('Demande impossible. Réessayez plus tard.')); } finally { button.disabled=false; }
  });
  document.getElementById('forgotPassword').addEventListener('click',async()=>{
    const input=document.getElementById('loginEmail');
    if (!input.value || !input.checkValidity()) { input.focus(); showToast(t("Indiquez votre adresse email.")); return; }
    const button=document.getElementById('forgotPassword'); button.disabled=true;
    try {
      const {error}=await db.auth.resetPasswordForEmail(input.value.trim(),{redirectTo:location.origin+location.pathname});
      if(error) throw error;
      showToast(t("Si un compte existe, un lien de réinitialisation sera envoyé."));
    } catch(error) { authFeedback("login",authErrorMessage(error)); } finally { button.disabled=false; }
  });
  document.getElementById('recoveryForm').addEventListener('submit',async event=>{
    event.preventDefault(); const password=document.getElementById('recoveryPassword').value;
    if(password.length<12) return;
    const button=event.target.querySelector('[type=submit]');button.disabled=true;
    try { const {error}=await db.auth.updateUser({password}); if(error) throw error;
      event.target.reset();closeModal(document.getElementById('recoveryModal'));showToast(t("Mot de passe modifié."));
    } catch { showToast(t("Lien expiré ou modification impossible. Demandez un nouveau lien.")); } finally { button.disabled=false; }
  });
  document.getElementById('profileForm').addEventListener('submit',async event=>{
    event.preventDefault(); if(!requireAccount()) return;
    const revision=authRevision, userId=currentUser.id;
    const button=event.target.querySelector('button');button.disabled=true;
    try { const profile=await apiChecked(db.from('profiles').update({full_name:document.getElementById('editProfileName').value.trim()}).eq('id',userId).select('*').single());
      if(revision!==authRevision) return;
      currentProfile=profile;
      updateAccountUI();renderProfile();showToast(t("Profil enregistré."));
    } catch { if(revision===authRevision) showToast(t("Profil non enregistré.")); } finally { button.disabled=false; }
  });
  async function renderAdminMessages() {
    const revision=authRevision;
    const target=document.getElementById('adminMessages');
    try {
      const messages=await apiChecked(db.from('contact_messages').select('name,email,message,created_at').order('created_at',{ascending:false}).limit(50));
      if(revision!==authRevision || currentProfile?.role!=='admin') return;
      target.replaceChildren();const title=document.createElement('h3');title.textContent=t("Messages reçus");target.appendChild(title);
      if(!messages.length) target.append(t("Aucun message."));
      messages.forEach(m=>{const item=document.createElement('p');item.textContent=m.name+' — '+m.email+' : '+m.message;target.appendChild(item);});
    } catch { if(revision===authRevision && currentProfile?.role==='admin') target.textContent=t("Messages indisponibles."); }
  }
  async function loadAds() {
    try {
      const [ads,slots]=await Promise.all(['ads','ad_slots'].map(t=>apiChecked(db.from(t).select('*'))));
      document.querySelectorAll('[data-ad-location]').forEach(el=>{
        const slot=slots.find(s=>s.location===el.dataset.adLocation && s.is_active);
        const ad=ads.find(a=>a.slot_id===slot?.id && a.status==='active' && (!a.starts_at || Date.parse(a.starts_at)<=Date.now()) && (!a.ends_at || Date.parse(a.ends_at)>Date.now()));
        el.replaceChildren();const url=window.DealBotBackend.safeUrl(ad?.destination_url);
        if(!ad || !url) {el.textContent=t("Espace partenaire disponible");return;}
        const label=document.createElement('span');label.textContent=t("Publicité · ")+ad.advertiser_name;
        const link=document.createElement('a');link.href=url;link.rel='sponsored noopener noreferrer';link.textContent=ad.title || ad.advertiser_name;
        const image=window.DealBotBackend.safeUrl(ad.image_url);
        if(image) {const img=document.createElement('img');img.src=image;img.alt=ad.title||ad.advertiser_name;img.loading='lazy';img.referrerPolicy='no-referrer';img.style.maxHeight='160px';img.onerror=()=>img.remove();link.appendChild(img);}
        el.append(label,link);
      });
    } catch { /* Empty slots remain visible without claiming an active advertiser. */ }
  }
  /* =========================================================
     LANGUAGE
     Traductions centralisées dans i18n.js ; textes statiques explicitement balisés.
  ========================================================== */

  function setLanguage(lang) {
    if (
      lang !== "fr" &&
      lang !== "en"
    ) {
      return;
    }

    state.lang = lang;
    window.DealBotI18n.setLanguage(lang);
    updateAccountUI();

    preferences.setItem(
      STORAGE.language,
      lang
    );

    document.documentElement.lang =
      lang;

    document
      .querySelectorAll(
        "[data-lang-switch]"
      )
      .forEach(function (button) {
        button.classList.toggle(
          "active",
          button.getAttribute(
            "data-lang-switch"
          ) === lang
        );
      });

    populateFilters();
    refreshCurrentPage();
    showCatalogStatus();
    loadAds();
    document.querySelectorAll("input,textarea,select").forEach(el=>el.setCustomValidity(""));

    showToast(
      t("Français sélectionné.")
    );
  }

  document
    .querySelectorAll(
      "[data-lang-switch]"
    )
    .forEach(function (button) {
      button.addEventListener(
        "click",
        function () {
          setLanguage(
            button.getAttribute(
              "data-lang-switch"
            )
          );
        }
      );
    });

  /* =========================================================
   ADMIN SHORTCUT — D + D
========================================================== */

let adminKeyTime = 0;

function openAdminPanel() {
  window.location.hash = "admin";
}

document.addEventListener("keydown", function (event) {
  const active = document.activeElement;

  const tag =
    active && active.tagName
      ? active.tagName.toLowerCase()
      : "";

  const typing =
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    (
      active &&
      active.isContentEditable
    );

  if (typing) {
    return;
  }

  if (
    event.key.toLowerCase() !== "d"
  ) {
    adminKeyTime = 0;
    return;
  }

  const now = Date.now();

  if (
    adminKeyTime &&
    now - adminKeyTime <= 700
  ) {
    adminKeyTime = 0;

    event.preventDefault();

    openAdminPanel();

    return;
  }

  adminKeyTime = now;
});
/* =========================================================
   ADMIN PANEL
========================================================== */

const adminDealModal =
  document.getElementById("adminDealModal");

const adminDealForm =
  document.getElementById("adminDealForm");

function populateAdminCategories() {
  const select =
    document.getElementById(
      "adminDealCategory"
    );

  select.innerHTML = "";

  CATEGORIES.forEach(function (category) {
    const option =
      document.createElement("option");

    option.value =
      category.id;

    option.textContent =
      category.fr;

    select.appendChild(option);
  });
}

async function renderAdmin() {
  const revision=authRevision;
  try {
    const {
      data: { user },
      error
    } = await db.auth.getUser();

    if(revision!==authRevision) return;
    if (error || !user) {
      currentProfile = null;
      updateAccountUI();

      showToast(
        t("Accès administrateur requis.")
      );

      updateHash("home");
      return;
    }

    if(revision!==authRevision) return;
    currentUser = user;

    const profile = await loadSupabaseProfile(user.id);
    if(revision!==authRevision) return;
    currentProfile = profile;
    updateAccountUI();

    if (
      !currentProfile ||
      currentProfile.role !== "admin"
    ) {
      showToast(
        t("Accès administrateur requis.")
      );

      updateHash("home");
      return;
    }



  } catch (error) {
    if(revision!==authRevision) return;
    currentProfile = null;
    updateAccountUI();
    console.error(
      "DealBot — Admin verification error:",
      error
    );

    updateHash("home");
    return;
  }
  renderAdminMessages();
  if(typeof api.demandAdmin==='function') {
    let demandPanel=document.getElementById('adminDemand');
    if(!demandPanel){demandPanel=document.createElement('section');demandPanel.id='adminDemand';demandPanel.className='state-box';document.querySelector('#page-admin .container').append(demandPanel);}
    demandPanel.textContent=t("Chargement des recherches…");
    api.demandAdmin().then(result=>{
      if(revision!==authRevision)return;demandPanel.replaceChildren();
      const title=document.createElement('h3');title.textContent=t("Demande du catalogue");demandPanel.append(title);
      (result.sources||[]).forEach(source=>{const line=document.createElement('p');line.textContent=source.network+' · '+source.program+' · '+source.mode+' · '+(source.last_consumed_at?new Date(source.last_consumed_at).toLocaleString(state.lang):'—');demandPanel.append(line);});
      if(!result.queries.length)demandPanel.append(t("Aucune recherche agrégée pour le moment."));
      result.queries.forEach(q=>{const row=document.createElement('p');row.textContent=q.query+' · '+(q.country||'—')+' · '+q.searches+' '+t("recherches")+' · '+q.result_count+' '+t("résultats")+' · '+q.clicked_searches+' '+t("recherches avec clic");demandPanel.append(row);});
    }).catch(()=>{demandPanel.textContent=t("Données de recherche indisponibles.");});
  }
  document.getElementById(
    "adminStatDeals"
  ).textContent =
    ADMIN_DEALS.length;

  document.getElementById(
    "adminStatCategories"
  ).textContent =
    CATEGORIES.length;

  document.getElementById(
    "adminStatFavorites"
  ).textContent =
    state.favorites.length;

  document.getElementById(
    "adminStatAlerts"
  ).textContent =
    state.alerts.length;

  const tbody =
    document.getElementById(
      "adminDealsBody"
    );

  tbody.innerHTML = "";

  ADMIN_DEALS.forEach(function (deal) {
    const row =
      document.createElement("tr");

    row.innerHTML = `
      <td>
        <strong>
          ${escapeHTML(deal.name)}
        </strong>
        <div>${t("Source")} : ${escapeHTML(deal.syncSource || t("Saisie manuelle"))}</div>
        ${deal.syncSource ? `<div>${t("Identifiant source")} : ${escapeHTML(deal.syncExternalId)} · ${t("Révision")} : ${escapeHTML(deal.syncRevision ?? '—')}</div>` : ''}
        <div>${t("Lien affilié")} : ${deal.affiliateOverride ? escapeHTML(new URL(deal.affiliateOverride).hostname) : t("Non renseigné")}</div>
      </td>

      <td>
        ${escapeHTML(
          categoryName(deal.category)
        )}
      </td>

      <td>
        ${escapeHTML(deal.store)}
      </td>

      <td>
        ${money(deal.price, deal.currency)}
      </td>

      <td>
        ${discount(deal)}%
      </td>

      <td>
        ${deal.score}/100
        <div>${deal.scoreMethod === 'automatic-v1' ? t("Calcul automatique v1") : t("Score éditorial")}</div>
      </td>

      <td>
        <div>${escapeHTML(t(({draft:'Brouillon',active:'Publié',paused:'En pause',expired:'Expiré',archived:'Archivé'})[deal.status] || 'Non renseigné'))}</div>
        <span class="admin-badge">
          ${escapeHTML(
            availabilityText(
              deal.availability
            )
          )}
        </span>
      </td>

      <td>
        <div class="admin-actions">

          <button
            type="button"
            class="btn ghost small"
            data-admin-edit="${deal.id}"
          >
            ${t("Modifier")}
          </button>

          <button
            type="button"
            class="btn ghost small"
            data-admin-delete="${deal.id}"
          >
            ${t("Supprimer")}
          </button>

        </div>
      </td>
    `;

    tbody.appendChild(row);
  });

  tbody
    .querySelectorAll(
      "[data-admin-edit]"
    )
    .forEach(function (button) {
      button.addEventListener(
        "click",
        function () {
          openAdminDealEditor(
            Number(
              button.getAttribute(
                "data-admin-edit"
              )
            )
          );
        }
      );
    });

  tbody
    .querySelectorAll(
      "[data-admin-delete]"
    )
    .forEach(function (button) {
      button.addEventListener(
        "click",
        function () {
          deleteAdminDeal(
            Number(
              button.getAttribute(
                "data-admin-delete"
              )
            )
          );
        }
      );
    });
}

function openAdminDealEditor(id) {
  populateAdminCategories();

  const deal =
    id ? ADMIN_DEALS.find(d=>d.id===id) : null;

  document.getElementById(
    "adminDealTitle"
  ).textContent =
    deal
      ? t("Modifier l'offre")
      : t("Ajouter une offre");

  document.getElementById(
    "adminDealId"
  ).value =
    deal ? deal.id : "";

  document.getElementById(
    "adminDealName"
  ).value =
    deal ? deal.name : "";

  document.getElementById(
    "adminDealCategory"
  ).value =
    deal
      ? deal.category
      : CATEGORIES[0]?.id || "";

  document.getElementById(
    "adminDealStore"
  ).value =
    deal ? deal.store : "";

  document.getElementById(
    "adminDealPrice"
  ).value =
    deal ? deal.price : "";

  document.getElementById(
    "adminDealOldPrice"
  ).value =
    deal ? deal.oldPrice : "";

  document.getElementById(
    "adminDealScore"
  ).value =
    deal ? deal.score : 70;

  document.getElementById('adminDealScore').disabled = deal?.scoreMethod === 'automatic-v1';

  document.getElementById(
    "adminDealAvailability"
  ).value =
    deal
      ? deal.availability
      : "available";

  document.getElementById(
    "adminDealUrl"
  ).value =
    deal
      ? deal.originalUrl || ""
      : "";

  document.getElementById(
    "adminDealDescription"
  ).value =
    deal
      ? deal.description
      : "";

  document.getElementById('adminDealStatus').value = deal?.status || 'draft';
  document.getElementById('adminDealCurrency').value = deal?.currency || 'MUR';
  document.getElementById('adminDealImage').value = deal?.imageUrl || '';
  document.getElementById('adminDealAffiliate').value = deal?.affiliateOverride || '';
  document.getElementById('adminDealStart').value = deal?.startsAt ? new Date(deal.startsAt).toISOString().slice(0,16) : '';
  document.getElementById('adminDealFeatured').checked = !!deal?.featured;
  document.getElementById('adminDealExpiry').value = deal?.expiresAt ? new Date(deal.expiresAt).toISOString().slice(0,16) : '';
  openModal(
    adminDealModal
  );
}

async function deleteAdminDeal(id) {
  if (currentProfile?.role !== 'admin') return;
  if (!window.confirm(t("Archiver cette offre ? Son historique sera conservé."))) return;
  try { await api.archiveDeal(id); await loadCatalogFromSupabase(); showToast(t("Offre archivée.")); }
  catch { showToast(t("Échec de l’archivage. Réessayez.")); }
}

document.getElementById(
  "adminAddDeal"
).addEventListener(
  "click",
  function () {
    openAdminDealEditor(null);
  }
);

document.getElementById(
  "closeAdminDealModal"
).addEventListener(
  "click",
  function () {
    closeModal(
      adminDealModal
    );
  }
);

document.getElementById(
  "cancelAdminDeal"
).addEventListener(
  "click",
  function () {
    closeModal(
      adminDealModal
    );
  }
);

adminDealForm.addEventListener('submit', async function(event) {
  event.preventDefault();
  if (currentProfile?.role !== 'admin') { showToast(t("Accès administrateur requis.")); return; }
  const value = id => document.getElementById(id).value.trim();
  const url = value('adminDealUrl'), image = value('adminDealImage');
  const affiliateUrl = value('adminDealAffiliate');
  if ([url,image,affiliateUrl].some(link => link && !window.DealBotBackend.safeUrl(link))) { showToast(t("Utilisez une URL HTTPS valide.")); return; }
  const startsAt = value('adminDealStart') ? new Date(value('adminDealStart')+'Z').toISOString() : null;
  const expiresAt = value('adminDealExpiry') ? new Date(value('adminDealExpiry')+'Z').toISOString() : null;
  if (startsAt && expiresAt && startsAt >= expiresAt) { showToast(t("L’expiration doit être après le début de publication.")); return; }
  const button = adminDealForm.querySelector('[type=submit]'); button.disabled = true;
  try {
    await api.saveDeal({id:value('adminDealId') || null,name:value('adminDealName'),store:value('adminDealStore'),
      category:value('adminDealCategory'),price:Number(value('adminDealPrice')),oldPrice:Number(value('adminDealOldPrice')),
      score:Number(value('adminDealScore')),availability:({available:'in_stock',outofstock:'out_of_stock',limited:'limited',unknown:'unknown'})[value('adminDealAvailability')],
      description:value('adminDealDescription'),url,currency:value('adminDealCurrency'),status:value('adminDealStatus'),imageUrl:image,
      affiliateUrl,startsAt,expiresAt,featured:document.getElementById('adminDealFeatured').checked});
    closeModal(adminDealModal);
    await loadCatalogFromSupabase();
    showToast(t("Offre enregistrée dans Supabase."));
  } catch(error) { showToast(t('Profil non enregistré.')); }
  finally { button.disabled=false; }
});
  /* =========================================================
     REFRESH
  ========================================================== */

  function refreshCurrentPage() {
    marketNotice();
    renderStats();
    renderFeatured();

    const active =
      document.querySelector(
        "[data-page-section].active"
      );

    if (!active) {
      return;
    }

    const page =
      active.getAttribute(
        "data-page-section"
      );

    if (page === "home") {
      renderHome();
    } else if (
      page === "explore"
    ) {
      renderExplore();
    } else if (
      page === "categories"
    ) {
      renderCategories();
    } else if (
      page === "deal"
    ) {
      renderDealDetail();
    } else if (
      page === "compare"
    ) {
      renderComparePicker();
    } else if (
      page === "intelligence"
    ) {
      renderIntelligence();
    } else if (
      page === "favorites"
    ) {
      renderFavorites();
    } else if (
      page === "alerts"
    ) {
      renderAlerts();
    } else if (
  page === "profile"
) {
  renderProfile();
} else if (
  page === "admin"
) {
  renderAdmin();
}
  }

  /* =========================================================
     INIT
  ========================================================== */

  function init() {
    state.lang = window.DealBotI18n.setLanguage(state.lang);
    document.documentElement.lang =
      state.lang;

    document
      .querySelectorAll(
        "[data-lang-switch]"
      )
      .forEach(function (button) {
        button.classList.toggle(
          "active",
          button.getAttribute(
            "data-lang-switch"
          ) === state.lang
        );
      });

    document.getElementById(
      "footerYear"
    ).textContent =
      new Date().getFullYear();

    populateFilters();
    updateAccountUI();
    renderStats();
    renderHome();

    const hash =
      window.location.hash
        .replace("#", "")
        .trim();

    if (
      hash.startsWith(
        "deal-"
      )
    ) {
      const id =
        Number(
          hash.replace(
            "deal-",
            ""
          )
        );

      if (Number.isSafeInteger(id) && id > 0) {
        state.currentDealId =
          id;

        navigate("deal");

        return;
      }
    }

    if (
      ROUTES.includes(
        hash
      )
    ) {
      navigate(hash);
    } else {
      navigate("home");
    }
  }

  document.addEventListener('keydown',event=>{
    if(event.key!=='Tab') return;
    const modal=document.querySelector('.modal-overlay.open');if(!modal) return;
    const items=[...modal.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]')];
    const first=items[0],last=items[items.length-1];
    if(event.shiftKey && document.activeElement===first) {event.preventDefault();last?.focus();}
    else if(!event.shiftKey && document.activeElement===last) {event.preventDefault();first?.focus();}
  });
  api = window.DealBotBackend.create(db);
  document.getElementById('retryAccount').addEventListener('click',async event=>{
    const button=event.currentTarget;button.disabled=true;
    try { await restoreSession(currentSession); } finally { button.disabled=false; }
  });
  document.getElementById('catalogStatus').querySelector('button').addEventListener('click',()=>{if(!personalReady) initializeSupabaseAuth();else loadCatalogFromSupabase();});
  document.getElementById('currencyFilter').addEventListener('change',event=>{currencyChosen=true;state.filters.currency=event.target.value;state.visibleDeals=DEALS_PER_PAGE;renderExplore();});
  init();
  initMarket();
  loadAds();
  initializeSupabaseAuth().catch(()=> { catalogState='error'; showCatalogStatus(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && personalReady) { loadCatalogFromSupabase(); if (currentUser) saveQueue.then(async()=>{
      const id=currentUser?.id, revision=authRevision, readRevision=++personalRevision; if (!id) return;
      try { const data=await api.personal(id); if(revision===authRevision && readRevision===personalRevision) { confirmedPersonalState=JSON.parse(JSON.stringify(data)); Object.assign(state,data); refreshCurrentPage(); } } catch {}
    }); }
  });

})();
