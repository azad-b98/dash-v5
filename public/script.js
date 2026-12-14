/**
 * Multi-Site Daily Operations & Issue Tracker
 * Client logic for Cloudflare Workers + Cloudflare D1 (Multi-User Isolated Workspaces).
 */

const AUTH_STORAGE_KEY = 'multisite_d1_user_session';

const state = {
  sites: [],
  isAuthenticated: false,
  token: '',
  user: null, // { id, username, displayName }
  activeSiteId: null,
  isLoading: true,
};

document.addEventListener('DOMContentLoaded', async () => {
  restoreUserSession();
  updateClock();
  setInterval(updateClock, 30000);
  bindEvents();
  syncRoleUI();
  renderDashboard();

  await fetchInitialData();
  window.addEventListener('resize', applyDesktopGridFit);
});

function restoreUserSession() {
  try {
    const raw = sessionStorage.getItem(AUTH_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.token && parsed.user) {
        state.token = parsed.token;
        state.user = parsed.user;
        state.isAuthenticated = true;
      }
    }
  } catch (_err) {
    state.token = '';
    state.user = null;
    state.isAuthenticated = false;
  }
}

function setUserSession(authenticated, token = '', user = null) {
  state.isAuthenticated = Boolean(authenticated && token && user);
  state.token = state.isAuthenticated ? token : '';
  state.user = state.isAuthenticated ? user : null;

  try {
    if (state.isAuthenticated) {
      sessionStorage.setItem(
        AUTH_STORAGE_KEY,
        JSON.stringify({ token: state.token, user: state.user })
      );
    } else {
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
    }
  } catch (_err) {
    // Ignore sessionStorage errors
  }

  syncRoleUI();
  renderDashboard();
  if (state.activeSiteId) {
    renderSiteDetailModal(state.activeSiteId);
  }
}

function getHeaders(includeJson = true) {
  const headers = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  return headers;
}

function updateClock() {
  const now = new Date();
  const dateEl = document.getElementById('live-date');
  const timeEl = document.getElementById('live-time');
  if (dateEl) {
    dateEl.textContent = now.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }
  if (timeEl) {
    timeEl.textContent = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

function bindEvents() {
  // User Login / Logout button
  document.getElementById('admin-btn')?.addEventListener('click', async () => {
    if (state.isAuthenticated) {
      setUserSession(false, '', null);
      showToast('Logged out — Viewing Public Read-Only Data');
      await fetchInitialData();
    } else {
      openLoginModal();
    }
  });

  // Empty state CTA button
  document.getElementById('empty-state-action-btn')?.addEventListener('click', () => {
    if (state.isAuthenticated) {
      openSiteModal();
    } else {
      openLoginModal();
    }
  });

  // Add Site button (Authenticated only)
  document.getElementById('add-site-btn')?.addEventListener('click', () => {
    if (!state.isAuthenticated) return openLoginModal();
    openSiteModal();
  });

  // Login modal events
  document.getElementById('login-form')?.addEventListener('submit', handleLoginSubmit);
  document.getElementById('close-login-modal-btn')?.addEventListener('click', closeLoginModal);
  document.getElementById('cancel-login-btn')?.addEventListener('click', closeLoginModal);

  // Site detail modal events
  document.getElementById('close-detail-modal-btn')?.addEventListener('click', closeSiteDetailModal);
  document.getElementById('close-detail-footer-btn')?.addEventListener('click', closeSiteDetailModal);
  document.getElementById('detail-edit-site-btn')?.addEventListener('click', () => {
    if (!state.isAuthenticated) return openLoginModal();
    const site = state.sites.find((s) => s.id === state.activeSiteId);
    if (site) openSiteModal(site);
  });
  document.getElementById('detail-add-issue-btn')?.addEventListener('click', () => {
    if (!state.isAuthenticated) return openLoginModal();
    if (state.activeSiteId) openIssueModal(state.activeSiteId);
  });
  document.getElementById('detail-delete-site-btn')?.addEventListener('click', handleDeleteActiveSite);

  // Site form modal events
  document.getElementById('site-form')?.addEventListener('submit', handleSiteFormSubmit);
  document.getElementById('close-site-modal-btn')?.addEventListener('click', closeSiteModal);
  document.getElementById('cancel-site-form-btn')?.addEventListener('click', closeSiteModal);

  // Issue form modal events
  document.getElementById('issue-form')?.addEventListener('submit', handleIssueFormSubmit);
  document.getElementById('close-issue-modal-btn')?.addEventListener('click', closeIssueModal);
  document.getElementById('cancel-issue-form-btn')?.addEventListener('click', closeIssueModal);
}

function syncRoleUI() {
  const roleBadge = document.getElementById('role-badge');
  const roleDot = document.getElementById('role-dot');
  const roleLabel = document.getElementById('role-label');
  const adminBtn = document.getElementById('admin-btn');
  const addSiteBtn = document.getElementById('add-site-btn');
  const detailAdminToolbar = document.getElementById('detail-admin-toolbar');
  const detailDeleteBtn = document.getElementById('detail-delete-site-btn');

  if (state.isAuthenticated && state.user) {
    const label = state.user.displayName || state.user.username;
    if (roleBadge) {
      roleBadge.className =
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30';
    }
    if (roleDot) roleDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse';
    if (roleLabel) roleLabel.textContent = `${label} • Private Workspace`;

    if (adminBtn) {
      adminBtn.className =
        'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-500/90 hover:bg-rose-500 text-white text-xs font-bold shadow-sm ring-1 ring-white/20 transition cursor-pointer';
      adminBtn.innerHTML = '<i data-lucide="log-out" class="w-3.5 h-3.5"></i><span>Logout</span>';
    }
    if (addSiteBtn) {
      addSiteBtn.classList.remove('hidden');
      addSiteBtn.classList.add('inline-flex');
    }
    if (detailAdminToolbar) {
      detailAdminToolbar.classList.remove('hidden');
      detailAdminToolbar.classList.add('flex');
    }
    if (detailDeleteBtn) {
      detailDeleteBtn.classList.remove('hidden');
      detailDeleteBtn.classList.add('inline-flex');
    }
  } else {
    if (roleBadge) {
      roleBadge.className =
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/10 text-indigo-100 border border-white/15';
    }
    if (roleDot) roleDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-400';
    if (roleLabel) roleLabel.textContent = 'Public View (Read-Only)';

    if (adminBtn) {
      adminBtn.className =
        'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-blue-600 hover:from-indigo-400 hover:to-blue-500 text-white text-xs font-bold shadow-sm ring-1 ring-white/20 transition cursor-pointer';
      adminBtn.innerHTML = '<i data-lucide="log-in" class="w-3.5 h-3.5"></i><span>User Login</span>';
    }
    if (addSiteBtn) {
      addSiteBtn.classList.add('hidden');
      addSiteBtn.classList.remove('inline-flex');
    }
    if (detailAdminToolbar) {
      detailAdminToolbar.classList.add('hidden');
      detailAdminToolbar.classList.remove('flex');
    }
    if (detailDeleteBtn) {
      detailDeleteBtn.classList.add('hidden');
      detailDeleteBtn.classList.remove('inline-flex');
    }
  }

  if (window.lucide) window.lucide.createIcons();
}

function normalizePayload(payload) {
  const rawSites = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.sites)
    ? payload.sites
    : [];
  const rawIssues = Array.isArray(payload?.issues) ? payload.issues : [];

  return rawSites.map((s, idx) => {
    const id = String(s.id ?? s.site_id ?? `site-${idx + 1}`);
    const issuesList = Array.isArray(s.issues)
      ? s.issues
      : rawIssues.filter((iss) => String(iss.site_id ?? iss.siteId) === id);

    return {
      id,
      name: s.name || s.site_name || 'Untitled Site',
      subtitle: s.subtitle || s.location || s.zone || '',
      issues: issuesList.map((iss, iIdx) => ({
        id: String(iss.id ?? iss.issue_id ?? `${id}-iss-${iIdx + 1}`),
        siteId: id,
        issue: iss.issue || iss.title || '',
        action: iss.action || iss.action_plan || '',
        date: iss.date || iss.dueDate || iss.due_date || iss.issue_date || '',
        dot: normalizeDotColor(iss.dot || iss.priority || iss.severity),
        status: (iss.status || (iss.resolved ? 'resolved' : 'pending')).toLowerCase(),
      })),
    };
  });
}

function normalizeDotColor(val) {
  const v = String(val || '').toLowerCase();
  if (v === 'red' || v === 'critical' || v === 'urgent') return 'red';
  if (v === 'green' || v === 'resolved' || v === 'done' || v === 'on-track') return 'green';
  return 'amber';
}

function getDotClass(dot) {
  if (dot === 'red') return 'bg-rose-600';
  if (dot === 'green') return 'bg-emerald-500';
  return 'bg-amber-500';
}

function getCardAccentStyle(metrics) {
  if (metrics.overallDot === 'red') {
    return {
      topBar: 'from-rose-600 via-red-500 to-orange-500',
      badgeBg: 'bg-rose-50 text-rose-700 border-rose-200',
      progressFill: 'bg-rose-500',
    };
  }
  if (metrics.overallDot === 'amber') {
    return {
      topBar: 'from-amber-500 via-orange-400 to-yellow-400',
      badgeBg: 'bg-amber-50 text-amber-800 border-amber-200',
      progressFill: 'bg-amber-500',
    };
  }
  if (metrics.total === 0) {
    return {
      topBar: 'from-indigo-500 via-blue-500 to-cyan-500',
      badgeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      progressFill: 'bg-indigo-500',
    };
  }
  return {
    topBar: 'from-emerald-500 via-teal-500 to-cyan-500',
    badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    progressFill: 'bg-emerald-500',
  };
}

function getDotTitle(dot) {
  if (dot === 'red') return 'Critical / Urgent';
  if (dot === 'green') return 'Resolved / On Track';
  return 'Pending / Attention';
}

async function fetchInitialData() {
  state.isLoading = true;
  renderDashboard();

  try {
    const res = await fetch('/api/bootstrap', {
      method: 'GET',
      headers: getHeaders(false),
    });

    if (res.ok) {
      const data = await res.json();
      state.sites = normalizePayload(data);
      // If token expired on server, reset session cleanly
      if (state.isAuthenticated && !data.user) {
        setUserSession(false, '', null);
      }
    } else {
      state.sites = [];
    }
  } catch (_err) {
    state.sites = [];
  } finally {
    state.isLoading = false;
    renderDashboard();
  }
}

function getSiteMetrics(site) {
  const issues = site.issues || [];
  const total = issues.length;
  const resolved = issues.filter((i) => i.status === 'resolved' || i.dot === 'green').length;
  const hasRed = issues.some((i) => i.dot === 'red' && i.status !== 'resolved');
  const hasAmber = issues.some((i) => i.dot === 'amber' && i.status !== 'resolved');

  let overallDot = 'green';
  let statusText = total === 0 ? 'On Track' : 'Resolved';
  if (hasRed) {
    overallDot = 'red';
    statusText = 'Critical';
  } else if (hasAmber || (total > 0 && resolved < total)) {
    overallDot = 'amber';
    statusText = 'Pending';
  }

  const progressPct = total > 0 ? Math.round((resolved / total) * 100) : 0;

  return {
    total,
    resolved,
    progressPct,
    overallDot,
    statusText,
    hasRed,
    hasAmber,
  };
}

function applyDesktopGridFit() {
  const grid = document.getElementById('sites-grid');
  if (!grid || grid.classList.contains('hidden')) return;

  const cards = grid.querySelectorAll(':scope > article').length;
  if (window.innerWidth < 1024) {
    grid.style.gridTemplateColumns = '';
    grid.style.gridTemplateRows = '';
    return;
  }

  let cols = 3;
  if (cards <= 1) cols = 1;
  else if (cards === 2 || cards === 4) cols = 2;
  else if (cards <= 6) cols = 3;
  else cols = 4;

  const rows = Math.max(1, Math.ceil(Math.max(1, cards) / cols));
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
}

function renderDashboard() {
  const grid = document.getElementById('sites-grid');
  const emptyState = document.getElementById('empty-state');
  const emptyTitle = document.getElementById('empty-state-title');
  const emptyDesc = document.getElementById('empty-state-desc');
  const emptyBtn = document.getElementById('empty-state-action-btn');
  const summaryEl = document.getElementById('header-summary');

  const totalSites = state.sites.length;
  const totalIssues = state.sites.reduce((sum, s) => sum + (s.issues?.length || 0), 0);

  if (summaryEl) {
    summaryEl.textContent = `${totalSites} ${totalSites === 1 ? 'Site' : 'Sites'} • ${totalIssues} ${totalIssues === 1 ? 'Issue' : 'Issues'}`;
  }

  if (state.isLoading && totalSites === 0) {
    emptyState?.classList.remove('hidden');
    emptyState?.classList.add('flex');
    grid?.classList.add('hidden');
    grid?.classList.remove('grid');
    if (emptyTitle) emptyTitle.textContent = 'Loading Site Operations...';
    if (emptyDesc) emptyDesc.textContent = 'Connecting to Cloudflare D1.';
    if (emptyBtn) emptyBtn.classList.add('hidden');
    return;
  }

  if (state.sites.length === 0) {
    emptyState?.classList.remove('hidden');
    emptyState?.classList.add('flex');
    grid?.classList.add('hidden');
    grid?.classList.remove('grid');

    if (emptyBtn) emptyBtn.classList.remove('hidden');
    if (emptyTitle) emptyTitle.textContent = 'No Sites Added Yet';
    if (emptyDesc) {
      emptyDesc.textContent = state.isAuthenticated
        ? 'Click Add Site at the top right to create your first site entry.'
        : 'Sign in with your username and password to manage your private sites.';
    }
    if (emptyBtn) {
      emptyBtn.innerHTML = state.isAuthenticated
        ? '<i data-lucide="plus" class="w-3.5 h-3.5"></i><span>Add First Site</span>'
        : '<i data-lucide="log-in" class="w-3.5 h-3.5"></i><span>User Login</span>';
    }

    if (window.lucide) window.lucide.createIcons();
    return;
  }

  emptyState?.classList.add('hidden');
  emptyState?.classList.remove('flex');
  grid?.classList.remove('hidden');
  grid?.classList.add('grid');

  const compact = state.sites.length > 6;

  grid.innerHTML = state.sites
    .map((site) => {
      const metrics = getSiteMetrics(site);
      const accent = getCardAccentStyle(metrics);
      const cardIssues = site.issues || [];

      return `
        <article
          role="button"
          tabindex="0"
          data-site-id="${escapeAttr(site.id)}"
          class="site-card bg-white rounded-2xl border border-slate-200/90 hover:border-indigo-300 shadow-sm hover:shadow-lg transition-all cursor-pointer flex flex-col justify-between overflow-hidden min-h-0 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          <!-- Formal Colourful Top Accent Bar -->
          <div class="h-1.5 w-full bg-gradient-to-r ${accent.topBar} shrink-0"></div>

          <!-- Card Header -->
          <div class="${compact ? 'px-3 pt-2 pb-1.5' : 'px-4 pt-2.5 pb-2'} border-b border-slate-100 bg-gradient-to-b from-slate-50/70 to-white shrink-0">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h2 class="${compact ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'} font-extrabold text-slate-900 truncate">
                  ${escapeHtml(site.name)}
                </h2>
                ${
                  site.subtitle
                    ? `<p class="text-[11px] font-medium text-indigo-600/90 truncate mt-0.5">${escapeHtml(site.subtitle)}</p>`
                    : ''
                }
              </div>

              <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-bold shrink-0 ${accent.badgeBg}">
                <span class="w-2 h-2 rounded-full ${getDotClass(metrics.overallDot)}" title="${escapeAttr(metrics.statusText)}"></span>
                <span>${metrics.progressPct}%</span>
              </div>
            </div>
          </div>

          <!-- Full Issue & Action + Date List -->
          <div class="${compact ? 'px-3 py-1.5 space-y-1' : 'px-4 py-2 space-y-1.5'} flex-1 min-h-0 flex flex-col justify-between">
            <div class="space-y-1.5 flex-1 min-h-0 overflow-y-auto thin-scroll pr-0.5">
              ${
                cardIssues.length > 0
                  ? cardIssues
                      .map((item) => {
                        const combinedText = item.action
                          ? `${item.issue} — ${item.action}`
                          : item.issue;
                        const rowBg =
                          item.dot === 'red' && item.status !== 'resolved'
                            ? 'bg-rose-50/60 border-rose-200/70'
                            : item.dot === 'amber' && item.status !== 'resolved'
                            ? 'bg-amber-50/60 border-amber-200/70'
                            : 'bg-slate-50/80 border-slate-200/75';
                        return `
                          <div class="rounded-xl border ${rowBg} ${
                            compact ? 'px-2.5 py-1' : 'px-3 py-1.5'
                          } flex items-start justify-between gap-2">
                            <div class="flex items-start gap-2 min-w-0">
                              <span
                                class="mt-1 w-2 h-2 rounded-full shrink-0 ${getDotClass(item.dot)}"
                                title="${escapeAttr(getDotTitle(item.dot))}"
                              ></span>
                              <p class="${
                                compact ? 'text-[10px] line-clamp-1' : 'text-[11px] line-clamp-2'
                              } font-medium text-slate-800 leading-snug ${
                                item.status === 'resolved' ? 'line-through text-slate-400' : ''
                              }">
                                ${escapeHtml(combinedText)}
                              </p>
                            </div>
                            <span class="text-[10px] font-semibold text-slate-500 whitespace-nowrap shrink-0 tabular-nums">
                              ${escapeHtml(formatDisplayDate(item.date))}
                            </span>
                          </div>
                        `;
                      })
                      .join('')
                  : `
                  <div class="h-full flex items-center justify-center text-xs font-medium text-slate-400 py-3">
                    No issues recorded
                  </div>
                `
              }
            </div>

            <!-- Card Footer -->
            <div class="pt-1.5 border-t border-slate-100 flex items-center justify-between text-[10px] font-semibold text-slate-500 shrink-0">
              <span>${metrics.total} ${metrics.total === 1 ? 'issue' : 'issues'}</span>
              <span class="text-indigo-600 hover:text-indigo-700 font-bold inline-flex items-center gap-0.5">
                <span>View Details</span>
                <i data-lucide="chevron-right" class="w-3 h-3"></i>
              </span>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('.site-card').forEach((card) => {
    const id = card.getAttribute('data-site-id');
    card.addEventListener('click', () => openSiteDetailModal(id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openSiteDetailModal(id);
      }
    });
  });

  applyDesktopGridFit();
  if (window.lucide) window.lucide.createIcons();
}

/**
 * User Login Modal
 */
function openLoginModal() {
  const modal = document.getElementById('login-modal');
  const userInput = document.getElementById('login-username');
  const passInput = document.getElementById('admin-password');
  const errEl = document.getElementById('login-error');
  if (errEl) errEl.classList.add('hidden');
  if (userInput) userInput.value = '';
  if (passInput) passInput.value = '';
  modal?.classList.remove('hidden');
  modal?.classList.add('flex');
  setTimeout(() => userInput?.focus(), 30);
  if (window.lucide) window.lucide.createIcons();
}

function closeLoginModal() {
  const modal = document.getElementById('login-modal');
  modal?.classList.add('hidden');
  modal?.classList.remove('flex');
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const userInput = document.getElementById('login-username');
  const passInput = document.getElementById('admin-password');
  const errEl = document.getElementById('login-error');
  const username = (userInput?.value || '').trim();
  const password = passInput?.value || '';

  if (errEl) errEl.classList.add('hidden');

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });

    if (res.ok) {
      const data = await res.json();
      setUserSession(true, data.token, data.user);
      closeLoginModal();
      showToast(`Welcome, ${data.user?.displayName || data.user?.username}`);
      await fetchInitialData();
      return;
    }

    errEl?.classList.remove('hidden');
  } catch (_err) {
    errEl?.classList.remove('hidden');
  }
}

/**
 * Site Detail Modal
 */
function openSiteDetailModal(siteId) {
  state.activeSiteId = siteId;
  syncRoleUI();
  renderSiteDetailModal(siteId);
  const modal = document.getElementById('site-detail-modal');
  modal?.classList.remove('hidden');
  modal?.classList.add('flex');
  if (window.lucide) window.lucide.createIcons();
}

function closeSiteDetailModal() {
  state.activeSiteId = null;
  const modal = document.getElementById('site-detail-modal');
  modal?.classList.add('hidden');
  modal?.classList.remove('flex');
}

function renderSiteDetailModal(siteId) {
  const site = state.sites.find((s) => s.id === siteId);
  if (!site) return;

  const metrics = getSiteMetrics(site);
  document.getElementById('detail-site-subtitle').textContent = site.subtitle || 'Site Location';
  document.getElementById('detail-modal-title').textContent = site.name;
  document.getElementById('detail-site-meta').textContent =
    `${metrics.total} ${metrics.total === 1 ? 'Issue' : 'Issues'} • ${metrics.resolved} Resolved • ${metrics.progressPct}% Complete`;

  const dotEl = document.getElementById('detail-site-status-dot');
  const labelEl = document.getElementById('detail-site-status-label');
  if (dotEl) dotEl.className = `w-2 h-2 rounded-full ${getDotClass(metrics.overallDot)}`;
  if (labelEl) labelEl.textContent = metrics.statusText;

  const listEl = document.getElementById('detail-issues-list');
  if (!listEl) return;

  const issues = site.issues || [];
  if (issues.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
        No issues recorded for this site yet.
      </div>
    `;
    return;
  }

  listEl.innerHTML = issues
    .map((item) => {
      const adminButtons = state.isAuthenticated
        ? `
          <div class="flex items-center gap-1">
            <button
              type="button"
              data-edit-issue="${escapeAttr(item.id)}"
              class="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition cursor-pointer"
              title="Edit issue"
            >
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
            <button
              type="button"
              data-delete-issue="${escapeAttr(item.id)}"
              class="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
              title="Delete issue"
            >
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        `
        : '';

      return `
        <div class="rounded-xl border border-slate-200 bg-white p-3.5 flex items-start justify-between gap-3 shadow-2xs">
          <div class="flex items-start gap-2.5 min-w-0">
            <span
              class="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${getDotClass(item.dot)}"
              title="${escapeAttr(getDotTitle(item.dot))}"
            ></span>
            <div class="min-w-0">
              <p class="text-sm font-bold text-slate-900 ${item.status === 'resolved' ? 'line-through text-slate-400' : ''}">
                ${escapeHtml(item.issue)}
              </p>
              <p class="text-xs text-slate-600 mt-0.5">
                <span class="font-semibold text-indigo-700">Action:</span> ${escapeHtml(item.action)}
              </p>
            </div>
          </div>
          <div class="flex flex-col items-end gap-1.5 shrink-0">
            <span class="text-[11px] font-semibold text-indigo-900 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-md tabular-nums">
              ${escapeHtml(formatDisplayDate(item.date))}
            </span>
            ${adminButtons}
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-edit-issue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.isAuthenticated) return openLoginModal();
      const issueId = btn.getAttribute('data-edit-issue');
      const target = issues.find((i) => i.id === issueId);
      if (target) openIssueModal(site.id, target);
    });
  });

  listEl.querySelectorAll('[data-delete-issue]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.isAuthenticated) return openLoginModal();
      const issueId = btn.getAttribute('data-delete-issue');
      await handleDeleteIssue(site.id, issueId);
    });
  });

  if (window.lucide) window.lucide.createIcons();
}

/**
 * Add / Edit Site Modal
 */
function openSiteModal(existingSite = null) {
  if (!state.isAuthenticated) return openLoginModal();

  document.getElementById('site-modal-title').textContent = existingSite ? 'Edit Site' : 'Add Site';
  document.getElementById('site-id-input').value = existingSite ? existingSite.id : '';
  document.getElementById('site-name-input').value = existingSite ? existingSite.name : '';
  document.getElementById('site-subtitle-input').value = existingSite ? existingSite.subtitle : '';

  const modal = document.getElementById('site-modal');
  modal?.classList.remove('hidden');
  modal?.classList.add('flex');
  setTimeout(() => document.getElementById('site-name-input')?.focus(), 30);
  if (window.lucide) window.lucide.createIcons();
}

function closeSiteModal() {
  const modal = document.getElementById('site-modal');
  modal?.classList.add('hidden');
  modal?.classList.remove('flex');
}

async function handleSiteFormSubmit(e) {
  e.preventDefault();
  if (!state.isAuthenticated) return openLoginModal();

  const idVal = document.getElementById('site-id-input').value.trim();
  const name = document.getElementById('site-name-input').value.trim();
  const subtitle = document.getElementById('site-subtitle-input').value.trim();
  if (!name) return;

  try {
    if (idVal) {
      const res = await fetch(`/api/sites/${encodeURIComponent(idVal)}`, {
        method: 'PUT',
        headers: getHeaders(true),
        body: JSON.stringify({ name, subtitle, pic: subtitle || '-' }),
      });
      if (res.ok) await fetchInitialData();
      showToast('Site updated');
    } else {
      const res = await fetch('/api/sites', {
        method: 'POST',
        headers: getHeaders(true),
        body: JSON.stringify({ name, subtitle, pic: subtitle || '-' }),
      });
      if (res.ok) await fetchInitialData();
      showToast('Site added');
    }
  } catch (_err) {
    showToast('Error saving site');
  }

  closeSiteModal();
  renderDashboard();
  if (state.activeSiteId) renderSiteDetailModal(state.activeSiteId);
}

async function handleDeleteActiveSite() {
  if (!state.isAuthenticated) return openLoginModal();
  const siteId = state.activeSiteId;
  if (!siteId) return;

  try {
    const res = await fetch(`/api/sites/${encodeURIComponent(siteId)}`, {
      method: 'DELETE',
      headers: getHeaders(false),
    });
    if (res.ok) {
      await fetchInitialData();
    }
  } catch (_err) {
    // Ignore
  }

  closeSiteDetailModal();
  renderDashboard();
  showToast('Site deleted');
}

/**
 * Add / Edit Issue & Action Modal
 */
function openIssueModal(siteId, existingIssue = null) {
  if (!state.isAuthenticated) return openLoginModal();

  document.getElementById('issue-modal-title').textContent = existingIssue ? 'Edit Issue & Action' : 'Add Issue & Action';
  document.getElementById('issue-id-input').value = existingIssue ? existingIssue.id : '';
  document.getElementById('issue-site-id-input').value = siteId;
  document.getElementById('issue-text-input').value = existingIssue ? existingIssue.issue : '';
  document.getElementById('issue-action-input').value = existingIssue ? existingIssue.action : '';
  document.getElementById('issue-date-input').value = existingIssue?.date || new Date().toISOString().split('T')[0];
  document.getElementById('issue-dot-input').value = existingIssue?.dot || 'red';
  document.getElementById('issue-status-input').value = existingIssue?.status || 'pending';

  const modal = document.getElementById('issue-modal');
  modal?.classList.remove('hidden');
  modal?.classList.add('flex');
  setTimeout(() => document.getElementById('issue-text-input')?.focus(), 30);
  if (window.lucide) window.lucide.createIcons();
}

function closeIssueModal() {
  const modal = document.getElementById('issue-modal');
  modal?.classList.add('hidden');
  modal?.classList.remove('flex');
}

async function handleIssueFormSubmit(e) {
  e.preventDefault();
  if (!state.isAuthenticated) return openLoginModal();

  const issueId = document.getElementById('issue-id-input').value.trim();
  const siteId = document.getElementById('issue-site-id-input').value.trim();
  const issue = document.getElementById('issue-text-input').value.trim();
  const action = document.getElementById('issue-action-input').value.trim();
  const date = document.getElementById('issue-date-input').value;
  const dot = document.getElementById('issue-dot-input').value;
  const status = document.getElementById('issue-status-input').value;

  if (!siteId || !issue || !action || !date) return;

  try {
    if (issueId) {
      const res = await fetch(`/api/issues/${encodeURIComponent(issueId)}`, {
        method: 'PUT',
        headers: getHeaders(true),
        body: JSON.stringify({
          site_id: siteId,
          title: issue,
          issue,
          action,
          dueDate: date,
          date,
          severity: dot === 'red' ? 'critical' : dot === 'green' ? 'normal' : 'attention',
          dot,
          resolved: status === 'resolved',
          status,
        }),
      });
      if (res.ok) await fetchInitialData();
      showToast('Issue updated');
    } else {
      const res = await fetch(`/api/sites/${encodeURIComponent(siteId)}/issues`, {
        method: 'POST',
        headers: getHeaders(true),
        body: JSON.stringify({
          title: issue,
          action,
          severity: dot === 'red' ? 'critical' : dot === 'green' ? 'normal' : 'attention',
          dueDate: date,
          resolved: status === 'resolved',
        }),
      });
      if (res.ok) await fetchInitialData();
      showToast('Issue added');
    }
  } catch (_err) {
    showToast('Error saving issue');
  }

  closeIssueModal();
  renderDashboard();
  if (state.activeSiteId) renderSiteDetailModal(state.activeSiteId);
}

async function handleDeleteIssue(siteId, issueId) {
  try {
    const res = await fetch(`/api/issues/${encodeURIComponent(issueId)}`, {
      method: 'DELETE',
      headers: getHeaders(false),
    });
    if (res.ok) await fetchInitialData();
  } catch (_err) {
    // Ignore
  }

  renderDashboard();
  if (state.activeSiteId) renderSiteDetailModal(state.activeSiteId);
  showToast('Issue removed');
}

/**
 * Helpers
 */
function formatDisplayDate(isoDate) {
  if (!isoDate) return '';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function showToast(message) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className =
    'bg-gradient-to-r from-slate-900 to-indigo-950 text-white text-xs font-semibold px-4 py-2.5 rounded-xl shadow-xl border border-indigo-500/40 transition-opacity duration-200';
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 220);
  }, 2400);
}

function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeAttr(str) {
  return escapeHtml(str);
}