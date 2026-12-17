'use strict';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const deptMap = {
  'Garbage collection': 'Municipal Corporation',
  'Road damage': 'Municipal / Public Works',
  Streetlight: 'Electricity / Local Authority',
  'Water leakage': 'Water Supply Department',
  Noise: 'Local Administration',
  'Bad smell': 'Municipal Corporation',
  Other: 'Local Administration'
};
const statuses = ['Submitted', 'Under Review', 'In Progress', 'Resolved', 'Escalated', 'Reopened'];
const evidenceLimit = 5 * 1024 * 1024;
const staticDemoAccount = { email: 'citizen@example.com', password: 'ResolveTrack123!' };
let currentUser = null;
let complaints = [];
let staff = [];
let meta = { responseTargetHours: 72, departments: [...new Set(Object.values(deptMap))] };
let report = null;
let reportComplaints = [];
let currentId = null;
let currentView = 'dashboard';
let toastTimer;
let chatHistory = [];
let resetToken = '';
let authStep = 'login';
const staticHosts = new Set(['complaintfile013.netlify.app']);
let staticDemo = new URLSearchParams(location.search).get('demo') === '1'
  || staticHosts.has(location.hostname.toLowerCase());
const demoNow = Date.now();
const demoTime = (hoursAgo) => new Date(demoNow - hoursAgo * 60 * 60 * 1000).toISOString();
const demoComplaints = [
  {
    id: 'RT-DEMO-1042',
    title: 'Water leak near the community park',
    category: 'Water leakage',
    department: deptMap['Water leakage'],
    location: '2nd Cross, Rajajinagar',
    status: 'In Progress',
    assigned: 'Demo service team',
    createdAt: demoTime(30),
    updatedAt: demoTime(5),
    overdue: false,
    description: 'A steady leak is coming from a roadside pipe near the park entrance.',
    evidence: [{
      id: 'RT-DEMO-EVIDENCE-1042',
      name: 'sample-water-leak.svg',
      type: 'image/svg+xml',
      createdAt: demoTime(29),
      description: 'Fictional illustration of water escaping from a pipe beside the park curb.',
      url: 'sample-water-leak.svg'
    }],
    history: [
      { title: 'Complaint submitted', at: demoTime(30), by: 'Demo resident', note: 'Report received by the portal.' },
      { title: 'Work started', at: demoTime(5), by: 'Demo service team', note: 'The location has been inspected.' }
    ]
  },
  {
    id: 'RT-DEMO-1038',
    title: 'Streetlight out on the walkway',
    category: 'Streetlight',
    department: deptMap.Streetlight,
    location: 'Vijayanagar, Ward 12',
    status: 'Submitted',
    assigned: 'Unassigned',
    createdAt: demoTime(110),
    updatedAt: demoTime(110),
    overdue: true,
    description: 'The streetlight beside the public walkway is not turning on after dark.',
    evidence: [],
    history: [
      { title: 'Complaint submitted', at: demoTime(110), by: 'Demo resident', note: 'Report received by the portal.' }
    ]
  },
  {
    id: 'RT-DEMO-1031',
    title: 'Pothole on the main road',
    category: 'Road damage',
    department: deptMap['Road damage'],
    location: '5th Main Road, Basaveshwaranagar',
    status: 'Under Review',
    assigned: 'Demo service team',
    createdAt: demoTime(52),
    updatedAt: demoTime(24),
    overdue: false,
    description: 'A large pothole has formed near the bus stop and needs inspection.',
    evidence: [],
    history: [
      { title: 'Complaint submitted', at: demoTime(52), by: 'Demo resident', note: 'Report received by the portal.' },
      { title: 'Under review', at: demoTime(24), by: 'Demo service team', note: 'The road location is being assessed.' }
    ]
  },
  {
    id: 'RT-DEMO-1025',
    title: 'Missed waste collection',
    category: 'Garbage collection',
    department: deptMap['Garbage collection'],
    location: 'Malleshwaram, Ward 7',
    status: 'Resolved',
    assigned: 'Demo service team',
    createdAt: demoTime(96),
    updatedAt: demoTime(72),
    resolvedAt: demoTime(72),
    overdue: false,
    description: 'Waste was left at the collection point after the scheduled pickup.',
    evidence: [],
    history: [
      { title: 'Complaint submitted', at: demoTime(96), by: 'Demo resident', note: 'Report received by the portal.' },
      { title: 'Resolved', at: demoTime(72), by: 'Demo service team', note: 'A follow-up collection was completed.' }
    ]
  },
  {
    id: 'RT-DEMO-1019',
    title: 'Noise from late-night construction',
    category: 'Noise',
    department: deptMap.Noise,
    location: 'Near Ward 4 community hall',
    status: 'Escalated',
    assigned: 'Demo service team',
    createdAt: demoTime(80),
    updatedAt: demoTime(18),
    overdue: false,
    description: 'Construction noise continued late at night near the residential block.',
    evidence: [],
    history: [
      { title: 'Complaint submitted', at: demoTime(80), by: 'Demo resident', note: 'Report received by the portal.' },
      { title: 'Escalated', at: demoTime(18), by: 'Demo service team', note: 'Referred for further review.' }
    ]
  }
];

const fmt = (date) => {
  try {
    return new Date(date).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
};
const dateShort = (date) => {
  try {
    return new Date(date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '—';
  }
};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));
const statusClass = (status) => String(status ?? 'Unknown').replaceAll(' ', '-');
const isOverdue = (complaint) => Boolean(complaint.overdue);

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && typeof options.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers });
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const error = new Error(body?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.setAttribute('role', 'status');
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 4000);
}

function setLoading(message) {
  $('#workspaceNotice').textContent = message;
  $('#workspaceNotice').setAttribute('role', 'status');
}

function showAuth(message = '') {
  currentUser = null;
  complaints = [];
  chatHistory = [];
  $('#chatMessages').replaceChildren();
  appendChatMessage('assistant', 'Hi! Tell me about the local issue and I can help you describe it clearly.');
  $('#appShell').hidden = true;
  $('#authScreen').hidden = false;
  clearSensitiveAuthFields();
  $('#accountContactForm').reset();
  $('#accountContactVerifyForm').reset();
  $('#accountContactVerifyForm').hidden = true;
  $('#changePasswordForm').reset();
  $('#authMessage').hidden = true;
  setAuthStep('login', message);
  $('#loginEmail').focus();
}

function clearSensitiveAuthFields() {
  [
    'loginForm', 'registerForm', 'adminVerifyForm', 'emailVerifyForm',
    'resetRequestForm', 'resetVerifyForm', 'resetCompleteForm'
  ].forEach((id) => $(`#${id}`).reset());
  resetToken = '';
  $$('[data-toggle-password]').forEach((button) => {
    const input = document.getElementById(button.dataset.togglePassword);
    input.value = '';
    input.type = 'password';
    button.textContent = 'Show';
    button.setAttribute('aria-label', 'Show password');
    button.setAttribute('aria-pressed', 'false');
  });
  $$('.password-rules').forEach((list) => updatePasswordRules(document.getElementById(list.dataset.for)));
}

function setAuthStep(step, message = '') {
  authStep = step;
  const forms = {
    login: 'loginForm',
    register: 'registerForm',
    admin: 'adminVerifyForm',
    verifyEmail: 'emailVerifyForm',
    resetRequest: 'resetRequestForm',
    resetVerify: 'resetVerifyForm',
    resetComplete: 'resetCompleteForm'
  };
  Object.values(forms).forEach((id) => { $(`#${id}`).hidden = true; });
  $(`#${forms[step]}`).hidden = false;
  const titles = {
    login: ['Welcome back', 'Sign in to your ResolveTrack account.'],
    register: ['Create your account', 'Create a citizen account to submit and track complaints.'],
    admin: ['Administrator verification', 'Enter the additional code sent to your verified email.'],
    verifyEmail: ['Verify your email', 'Enter the one-time code to activate your account.'],
    resetRequest: ['Recover your account', 'Use your registered email or verified phone number.'],
    resetVerify: ['Enter your recovery code', 'Codes are single-use and expire after 10 minutes.'],
    resetComplete: ['Choose a new password', 'Set a strong password to finish account recovery.']
  };
  $('#authTitle').textContent = titles[step][0];
  $('#authDescription').textContent = titles[step][1];
  $('#authSwitchRow').hidden = false;
  const isSwitchable = ['login', 'register'].includes(step);
  $('#authSwitchText').textContent = isSwitchable
    ? (step === 'register' ? 'Already registered?' : 'New to ResolveTrack?')
    : 'Have an account?';
  $('#authSwitch').textContent = isSwitchable
    ? (step === 'register' ? 'Sign in' : 'Create a citizen account')
    : 'Back to sign in';
  $('#authError').textContent = message;
  $('#authError').hidden = !message;
}

function showAuthMessage(message) {
  $('#authMessage').textContent = message;
  $('#authMessage').hidden = !message;
}

function showAccountFeedback(message) {
  $('#accountFeedback').textContent = message;
  $('#accountFeedback').hidden = !message;
}

function showApp() {
  $('#authScreen').hidden = true;
  $('#appShell').hidden = false;
  $('#signedInUser').textContent = staticDemo
    ? 'Sample account · local preview'
    : `${currentUser.name} · ${currentUser.role}${currentUser.department ? ` · ${currentUser.department}` : ''}`;
  const staffMember = ['staff', 'admin'].includes(currentUser.role);
  $('#navNew').hidden = staticDemo || staffMember;
  $('#newComplaintBtn').hidden = staticDemo || staffMember;
  $('#newComplaintBtn2').hidden = staticDemo || staffMember;
  $('#notificationsBtn').hidden = staticDemo;
  $('#logoutBtn').hidden = staticDemo;
  $('[data-view="account"]').hidden = staticDemo;
  updateChatAvailability();
  document.querySelector('[data-view="complaints"]').lastChild.textContent = currentUser.role === 'staff' ? ' Department queue' : ' All complaints';
  $('#workspaceNotice').textContent = staticDemo
    ? 'Static demo preview: these are fictional sample records. Login, submissions, uploads, notifications, and shared storage are disabled.'
    : currentUser.role === 'staff'
      ? `Department queue: ${currentUser.department}. The response target is ${meta.responseTargetHours} hours.`
      : `The response target is ${meta.responseTargetHours} hours. Complaint data is loaded from the shared database.`;
  $('.sidebar-foot').innerHTML = staticDemo
    ? 'Sample workspace<br><span style="color:#aebbd2">Fictional sample records</span>'
    : 'Secure workspace<br><span style="color:#aebbd2">Role-based complaint queues</span>';
  if (staticDemo) {
    $('#heroSubtitle').textContent = 'Explore a sample civic-issue workflow, from submission to resolution.';
    $('#heroPill').textContent = '● ResolveTrack Preview';
    $('#dashboardDescription').textContent = 'Explore fictional sample complaints and the portal interface.';
    $('#view-dashboard .quick-card:nth-child(1) p').textContent = 'Search sample records and view progress.';
    $('#view-dashboard .quick-card:nth-child(2) p').textContent = 'View sample status mix and workload.';
    $('#view-dashboard .chart-panel:nth-child(1) .chart-sub').textContent = 'Sample complaint volume by suggested department';
    $('#view-dashboard .chart-panel:nth-child(2) .chart-sub').textContent = 'Distribution across fictional sample complaints';
    $('#recentHeading').textContent = 'Recent sample complaints';
    $('#recentDescription').textContent = 'Open an example report to view its sample history.';
    $('#complaintPageTitle').textContent = 'Sample complaints';
    $('#complaintPageDescription').textContent = 'Search and filter fictional reports, or open one to view its example history.';
    $('#view-about .page-head h2').textContent = 'About this static demo';
    $('#view-about .page-head p').textContent = 'This read-only preview uses fictional sample records. Login, complaint submission, evidence uploads, and shared storage are disabled.';
    $('#view-about .detail-grid').innerHTML = '<div class="detail-card"><h3>Example workflow</h3><p class="detail-desc">The full server-backed application can accept reports, route them to departments, track progress, and retain an action history.</p></div><div class="detail-card"><h3>Static demo limits</h3><p class="detail-desc">Only navigation, sample details, filtering, local analytics, and report export work here. The demo does not save changes or contact a server.</p></div>';
  }
}

function showStaticLogin() {
  $('#appShell').hidden = true;
  $('#authScreen').hidden = false;
  $('#loginForm').hidden = true;
  $('#registerForm').hidden = true;
  $('#authSwitchRow').hidden = true;
  $('#authError').hidden = true;
  $('#authMessage').hidden = true;
  $('#staticDemoPrompt').hidden = false;
  $('#demoCredentials').hidden = false;
  $('#demoCredentials').textContent = `Example account: ${staticDemoAccount.email} · Password: ${staticDemoAccount.password}`;
  $('#staticDemoLoginForm').hidden = false;
  $('#staticDemoEmail').value = staticDemoAccount.email;
  $('#staticDemoPassword').value = staticDemoAccount.password;
  $('#staticDemoError').hidden = true;
  $('#openDemoBtn').hidden = false;
  $('#authFooter').hidden = true;
  $('#authTitle').textContent = 'Welcome to ResolveTrack';
  $('#authDescription').textContent = 'Use the example account below to open the sample complaint portal.';
}

function enterStaticDemo() {
  currentUser = { name: 'Citizen', role: 'citizen' };
  complaints = demoComplaints;
  showApp();
  renderStats();
  renderAll();
  renderDepartments();
  renderMap();
  populateDepartmentFilter();
}

function signInToStaticDemo(event) {
  event.preventDefault();
  const email = $('#staticDemoEmail').value.trim().toLowerCase();
  const password = $('#staticDemoPassword').value;
  if (email !== staticDemoAccount.email || password !== staticDemoAccount.password) {
    $('#staticDemoError').textContent = 'Use the example credentials shown above.';
    $('#staticDemoError').hidden = false;
    return;
  }
  enterStaticDemo();
}

function go(view) {
  if (staticDemo && view === 'account') return;
  currentView = view;
  $$('.view').forEach((section) => section.classList.remove('active'));
  $(`#view-${view}`)?.classList.add('active');
  $$('.nav button[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  const names = {
    dashboard: 'Overview', complaints: currentUser?.role === 'staff' ? 'Department queue' : 'All complaints',
    tracking: 'Track by ID', analytics: 'Analytics', departments: 'Departments',
    map: 'Issue map', assistant: 'Smart assistant', account: 'Account & security',
    about: 'How it works', detail: 'Complaint details'
  };
  $('#crumbName').textContent = names[view] || 'Overview';
  $('#topTitle').textContent = view === 'dashboard' ? 'Complaint overview' : names[view] || 'ResolveTrack';
  if (view === 'dashboard') renderStats();
  if (view === 'complaints') renderAll();
  if (view === 'analytics') loadAnalytics().catch(showError);
  if (view === 'departments') renderDepartments();
  if (view === 'map') renderMap();
  if (view === 'account') loadAccount().catch(showError);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showError(error) {
  if (error.status === 401) {
    showAuth('Your session expired. Please sign in again.');
    return;
  }
  toast(error.message || 'Something went wrong. Please try again.');
}

async function loadWorkspace() {
  setLoading('Loading your secure workspace…');
  const [session, serverMeta] = await Promise.all([api('/api/auth/me'), api('/api/meta')]);
  currentUser = session.user;
  meta = serverMeta;
  showApp();
  await refreshComplaints();
  renderStats();
  renderAll();
  renderPremium();
  await loadNotifications();
  if (currentUser.role !== 'citizen') {
    try {
      staff = await api('/api/staff');
    } catch (error) {
      showError(error);
    }
  }
  if (currentView === 'analytics') await loadAnalytics();
}

async function refreshComplaints(query = '') {
  complaints = await api(`/api/complaints${query}`);
  return complaints;
}

function statusCounts() {
  return statuses.map((status) => [status, complaints.filter((item) => item.status === status).length])
    .filter((entry) => entry[1] > 0);
}

function chartRows(target, entries) {
  const element = $(target);
  if (!element) return;
  const max = Math.max(1, ...entries.map((item) => item[1]));
  element.innerHTML = entries.length
    ? entries.map(([label, count]) => `<div class="bar-row"><span>${esc(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.max(count ? 4 : 0, count / max * 100)}%"></div></div><strong>${count}</strong></div>`).join('')
    : '<p class="small-muted">No data for these filters.</p>';
}

function deptCounts() {
  const counts = {};
  complaints.forEach((item) => {
    counts[item.department] = (counts[item.department] || 0) + 1;
  });
  return Object.entries(counts).sort((left, right) => right[1] - left[1]);
}

function renderPremium() {
  chartRows('#deptBars', deptCounts());
  const counts = statusCounts();
  const colors = {
    Submitted: '#6558e8', 'Under Review': '#f2b84b', 'In Progress': '#438fe4',
    Resolved: '#12a594', Escalated: '#e35d6a', Reopened: '#9b6be5'
  };
  let degrees = 0;
  const parts = counts.map(([name, count]) => {
    const next = degrees + (complaints.length ? count / complaints.length * 360 : 0);
    const part = `${colors[name]} ${degrees}deg ${next}deg`;
    degrees = next;
    return part;
  });
  $('#statusDonut').style.background = complaints.length
    ? `conic-gradient(${parts.join(',')})` : 'conic-gradient(#dbe2ef 0 360deg)';
  $('#donutTotal').textContent = complaints.length;
  $('#statusLegend').innerHTML = (counts.length ? counts : [['No data', 0]])
    .map(([name, count]) => `<span><i class="dot" style="background:${colors[name] || '#dbe2ef'}"></i>${esc(name)} <strong>${count}</strong></span>`)
    .join('');
}

function badge(status) {
  return `<span class="status ${esc(statusClass(status))}">${esc(status)}</span>`;
}

function row(complaint, withAssigned = false) {
  const overdue = isOverdue(complaint) ? `<div class="sub" style="color:#bd3e3e">Overdue · no department response within ${meta.responseTargetHours}h</div>` : '';
  return `<tr><td><div class="complaint-title">${esc(complaint.title)}</div><div class="sub"><span class="id">${esc(complaint.id)}</span> · ${dateShort(complaint.createdAt)}</div>${overdue}</td><td>${esc(complaint.category)}<div class="sub">${esc(complaint.department)}</div></td><td>${esc(complaint.location)}</td>${withAssigned ? `<td>${esc(complaint.assigned || 'Unassigned')}</td>` : ''}<td>${badge(complaint.status)}</td><td>${fmt(complaint.updatedAt)}</td><td><button class="btn btn-secondary btn-small" data-open-id="${esc(complaint.id)}">View</button></td></tr>`;
}

function renderStats() {
  const stats = [
    ['Total complaints', complaints.length, '▤', staticDemo ? 'Fictional samples' : 'Authorized records'],
    ['Pending', complaints.filter((item) => ['Submitted', 'Under Review', 'Reopened'].includes(item.status)).length, '◷', 'Awaiting action'],
    ['In progress', complaints.filter((item) => item.status === 'In Progress').length, '↻', 'Being handled'],
    ['Resolved', complaints.filter((item) => item.status === 'Resolved').length, '✓', 'Marked complete'],
    ['Overdue', complaints.filter(isOverdue).length, '!', `${meta.responseTargetHours}h response target`]
  ];
  $('#stats').innerHTML = stats.map(([label, count, icon, note]) => `<div class="stat"><div class="stat-top">${label}<span class="stat-icon">${icon}</span></div><div class="stat-num">${count}</div><div class="stat-note">${note}</div></div>`).join('');
  const recent = [...complaints].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 5);
  $('#recentRows').innerHTML = recent.length
    ? recent.map((item) => row(item)).join('')
    : '<tr><td colspan="6"><div class="empty"><strong>No complaints yet</strong>Submit a complaint to get started.</div></td></tr>';
  renderPremium();
}

function filteredComplaints() {
  const query = ($('#searchInput')?.value || '').trim().toLowerCase();
  const status = $('#statusFilter')?.value || '';
  const category = $('#categoryFilter')?.value || '';
  return complaints.filter((item) =>
    (!query || [item.id, item.title, item.location, item.department].some((value) => String(value).toLowerCase().includes(query)))
    && (!status || item.status === status)
    && (!category || item.category === category))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function renderAll() {
  const list = filteredComplaints();
  $('#resultCount').textContent = `${list.length} complaint${list.length === 1 ? '' : 's'} found`;
  $('#allRows').innerHTML = list.length
    ? list.map((item) => row(item, true)).join('')
    : '<tr><td colspan="7"><div class="empty"><strong>No matching complaints</strong>Try another search or filter.</div></td></tr>';
}

function openModal() {
  $('#complaintModal').classList.add('open');
  $('#title').focus();
}

function closeModal() {
  $('#complaintModal').classList.remove('open');
  $('#complaintForm').reset();
}

async function openDetail(id) {
  try {
    const complaint = staticDemo
      ? complaints.find((item) => item.id === id)
      : await api(`/api/complaints/${encodeURIComponent(id)}`);
    if (!complaint) {
      const error = new Error('Sample complaint not found.');
      error.status = 404;
      throw error;
    }
    currentId = complaint.id;
    go('detail');
    $('#detailHeading').textContent = complaint.id;
    $('#detailSub').textContent = `Submitted ${dateShort(complaint.createdAt)} · Last updated ${fmt(complaint.updatedAt)}`;
    const canManage = ['staff', 'admin'].includes(currentUser.role);
    const evidenceItems = Array.isArray(complaint.evidence) ? complaint.evidence : [];
    const evidence = evidenceItems.length
      ? `<ul class="evidence-list">${evidenceItems.map((item) => {
        const type = typeof item.type === 'string' ? item.type : '';
        const isImage = /^image\/(?:jpeg|png|gif|webp|svg\+xml)$/i.test(type);
        const isVideo = /^video\/(mp4|webm)$/i.test(type);
        const description = typeof item.description === 'string' ? item.description.trim() : '';
        const mediaPreview = isImage
          ? `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer"><img class="evidence-preview" src="${esc(item.url)}" alt="Preview of ${esc(item.name)}" loading="lazy"></a>`
          : isVideo
            ? `<video class="evidence-preview" controls preload="metadata"><source src="${esc(item.url)}" type="${esc(type)}">Video preview is unavailable in this browser.</video>`
            : '';
        const size = Number(item.size) > 0 ? `${Math.max(1, Math.ceil(Number(item.size) / 1024))} KB` : '';
        return `<li class="evidence-item"><div class="evidence-item-head"><span class="evidence-type">${isImage ? 'Image' : isVideo ? 'Video' : 'File'}</span><a class="evidence-link" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.name || 'Supporting file')}</a></div><div class="evidence-meta">${esc(type || 'Type unavailable')}${size ? ` · ${size}` : ''} · Uploaded ${esc(item.createdAt ? fmt(item.createdAt) : 'date unavailable')}</div>${description ? `<p class="evidence-description">${esc(description)}</p>` : ''}${mediaPreview}</li>`;
      }).join('')}</ul>`
      : '<p class="small-muted">No supporting files are attached to this complaint.</p>';
    const history = Array.isArray(complaint.history) ? [...complaint.history] : [];
    const timeline = history
      .sort((first, second) => new Date(first.at).getTime() - new Date(second.at).getTime())
      .map((event) => `<li class="event"><div class="event-title">${esc(event.title)}</div><div class="event-time"><time datetime="${esc(event.at)}">${esc(fmt(event.at))}</time> · Added by ${esc(event.by || 'Unknown')}</div><div class="event-note">${esc(event.note)}</div></li>`)
      .join('');
    const actionControls = canManage
      ? `<div class="action-stack"><label for="actionStatus">Update status</label><select id="actionStatus"><option value="">Keep current status</option>${statuses.filter((status) => status !== 'Submitted').map((status) => `<option value="${esc(status)}" ${complaint.status === status ? 'selected' : ''}>${esc(status)}</option>`).join('')}</select><label for="assignStaff">Assign staff</label><select id="assignStaff"><option value="">Keep current assignment</option><option value="__unassign__">Unassigned</option>${staff.map((person) => `<option value="${esc(person.id)}" ${complaint.assignedUserId === person.id ? 'selected' : ''}>${esc(person.name)} · ${esc(person.department)}</option>`).join('')}</select><label for="actionNote">Action note *</label><textarea id="actionNote" maxlength="1000" required placeholder="Describe the action taken…"></textarea><button class="btn btn-primary" id="saveAction">Save update</button></div>`
      : '<p class="detail-desc">Your complaint status and action history are shown here.</p>';
    const selfActions = !staticDemo && currentUser.role === 'citizen'
      ? `<div class="action-stack"><label for="escalationNote">${complaint.status === 'Resolved' ? 'Reason for reopening' : 'Reason for escalation'}</label><textarea id="escalationNote" maxlength="1000" required placeholder="Explain why this needs more attention…"></textarea>${complaint.status === 'Resolved' ? '<button class="btn btn-secondary" id="reopenBtn">Reopen complaint</button>' : complaint.status === 'Escalated' ? '' : '<button class="btn btn-secondary" id="escalateBtn">Escalate complaint</button>'}</div>`
      : staticDemo
        ? '<p class="detail-desc">Read-only sample record. Updates are not saved in this static demo.</p>'
        : '';
    $('#detailContent').innerHTML = `
      <div class="detail-grid">
        <div>
          <div class="detail-card">
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap">${badge(complaint.status)}<span class="small-muted">ID: ${esc(complaint.id)}</span></div>
            <div class="detail-title">${esc(complaint.title)}</div>
            <div class="detail-desc">${esc(complaint.description)}</div>
            <div class="meta-grid">
              <div><div class="meta-label">Category</div><div class="meta-value">${esc(complaint.category)}</div></div>
              <div><div class="meta-label">Department</div><div class="meta-value">${esc(complaint.department)}</div></div>
              <div><div class="meta-label">Location</div><div class="meta-value">${esc(complaint.location)}</div></div>
              <div><div class="meta-label">Assigned staff</div><div class="meta-value">${esc(complaint.assigned || 'Unassigned')}</div></div>
              <div><div class="meta-label">Submitted</div><div class="meta-value">${dateShort(complaint.createdAt)}</div></div>
              ${Object.hasOwn(complaint, 'contact') ? `<div><div class="meta-label">Contact</div><div class="meta-value">${esc(complaint.contact || 'Not provided')}</div></div>` : ''}
            </div>
          </div>
          <div class="detail-card">
            <h3>📎 Supporting evidence <span class="small-muted">(${evidenceItems.length})</span></h3>
            ${evidence}
          </div>
          <div class="detail-card">
            <h3>🕒 Updates & resolution timeline</h3>
            <p class="small-muted">Complaint notes and actions, oldest to newest.</p>
            ${timeline
              ? `<ol class="timeline" aria-label="Complaint updates in chronological order">${timeline}</ol>`
              : '<p class="small-muted">No updates have been recorded.</p>'}
          </div>
        </div>
        <div><div class="detail-card"><h3>Complaint actions</h3>${actionControls}${selfActions}</div></div>
      </div>`;
    if (complaint.ownerContact?.email || complaint.ownerContact?.phone) {
      const availableContacts = [
        complaint.ownerContact.email && `Email: ${esc(complaint.ownerContact.email)}`,
        complaint.ownerContact.phone && `Phone: ${esc(complaint.ownerContact.phone)}`
      ].filter(Boolean).join('<br>');
      $('#detailContent .meta-grid').insertAdjacentHTML(
        'beforeend',
        `<div><div class="meta-label">Citizen contact (shared by account holder)</div><div class="meta-value">${availableContacts}</div></div>`
      );
    }
    if (canManage) $('#saveAction').onclick = () => saveAction(complaint);
    if ($('#escalateBtn')) $('#escalateBtn').onclick = () => selfAction(complaint, 'Escalated');
    if ($('#reopenBtn')) $('#reopenBtn').onclick = () => selfAction(complaint, 'Reopened');
  } catch (error) {
    showError(error);
  }
}

async function saveAction(complaint) {
  const saveButton = $('#saveAction');
  const status = $('#actionStatus').value;
  const assignment = $('#assignStaff').value;
  const note = $('#actionNote').value.trim();
  const body = { note };
  if (status && status !== complaint.status) body.status = status;
  if (assignment === '__unassign__') body.assignedUserId = null;
  else if (assignment && assignment !== complaint.assignedUserId) body.assignedUserId = assignment;
  if (!Object.hasOwn(body, 'status') && !Object.hasOwn(body, 'assignedUserId')) return toast('Choose a new status or staff assignment.');
  if (!note) return toast('Add an action note before saving.');
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';
  try {
    await api(`/api/complaints/${encodeURIComponent(complaint.id)}`, { method: 'PATCH', body: JSON.stringify(body) });
    await refreshComplaints();
    renderStats();
    renderAll();
    await openDetail(complaint.id);
    toast('Complaint update saved.');
  } catch (error) {
    showError(error);
  } finally {
    if (saveButton.isConnected) {
      saveButton.disabled = false;
      saveButton.textContent = 'Save update';
    }
  }
}

async function selfAction(complaint, status) {
  const saveButton = $('#escalateBtn') || $('#reopenBtn');
  const note = $('#escalationNote').value.trim();
  if (!note) return toast('Please provide a reason.');
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';
  try {
    await api(`/api/complaints/${encodeURIComponent(complaint.id)}`, {
      method: 'PATCH', body: JSON.stringify({ status, note })
    });
    await refreshComplaints();
    renderStats();
    renderAll();
    await openDetail(complaint.id);
    toast(`Complaint ${status.toLowerCase()}.`);
    await loadNotifications();
  } catch (error) {
    showError(error);
  } finally {
    if (saveButton.isConnected) {
      saveButton.disabled = false;
      saveButton.textContent = status === 'Reopened' ? 'Reopen complaint' : 'Escalate complaint';
    }
  }
}

async function submitComplaint(event) {
  event.preventDefault();
  const submitButton = $('#complaintForm button[type="submit"]');
  submitButton.disabled = true;
  submitButton.textContent = 'Saving…';
  const file = $('#evidence').files[0];
  const evidenceDescription = $('#evidenceDescription').value.trim();
  if (file && file.size > evidenceLimit) {
    toast('Evidence file must be 5 MB or smaller.');
    submitButton.disabled = false;
    submitButton.textContent = 'Submit complaint →';
    return;
  }
  const payload = {
    title: $('#title').value,
    category: $('#category').value,
    location: $('#location').value,
    description: $('#description').value,
    contact: $('#contact').value
  };
  try {
    const complaint = await api('/api/complaints', { method: 'POST', body: JSON.stringify(payload) });
    let evidenceError = '';
    if (file) {
      try {
        await api(`/api/complaints/${encodeURIComponent(complaint.id)}/evidence`, {
          method: 'POST',
          body: file,
          headers: {
            'Content-Type': file.type,
            'X-File-Name': encodeURIComponent(file.name),
            ...(evidenceDescription ? { 'X-File-Description': encodeURIComponent(evidenceDescription) } : {})
          }
        });
      } catch (error) {
        evidenceError = ` Complaint saved, but evidence upload failed: ${error.message}`;
      }
    }
    closeModal();
    await refreshComplaints();
    renderStats();
    renderAll();
    go('complaints');
    toast(`Complaint submitted. Your ID is ${complaint.id}.${evidenceError}`);
    await openDetail(complaint.id);
    await loadNotifications();
  } catch (error) {
    showError(error);
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Submit complaint →';
  }
}

async function trackComplaint() {
  const id = $('#trackInput').value.trim().toUpperCase();
  if (!id) {
    $('#trackResult').innerHTML = '<div class="empty"><strong>Enter a complaint ID</strong>Use the ID shown after submitting your report.</div>';
    return;
  }
  $('#trackResult').innerHTML = '<div class="empty" role="status">Looking up complaint…</div>';
  try {
    const complaint = staticDemo
      ? complaints.find((item) => item.id.toUpperCase() === id)
      : await api(`/api/complaints/${encodeURIComponent(id)}`);
    if (!complaint) {
      const error = new Error('Complaint not found.');
      error.status = 404;
      throw error;
    }
    const link = `<button class="btn btn-primary btn-small" data-open-id="${esc(complaint.id)}">View full history</button>`;
    $('#trackResult').innerHTML = `<div style="padding:0 22px 22px"><div class="detail-card"><div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">${badge(complaint.status)}<span class="id">${esc(complaint.id)}</span></div><h3 style="margin-top:13px">${esc(complaint.title)}</h3><p class="small-muted">${esc(complaint.department)} · ${esc(complaint.location)}</p>${link}</div></div>`;
  } catch (error) {
    if (error.status === 404) $('#trackResult').innerHTML = '<div class="empty"><strong>Complaint not found</strong>Check the ID, or sign in with the account that submitted it.</div>';
    else showError(error);
  }
}

function buildReportQuery() {
  const params = new URLSearchParams();
  if ($('#reportFrom').value) params.set('from', $('#reportFrom').value);
  if ($('#reportTo').value) params.set('to', $('#reportTo').value);
  if ($('#reportDepartment').value) params.set('department', $('#reportDepartment').value);
  return params.toString();
}

async function loadAnalytics() {
  if (staticDemo) {
    const from = $('#reportFrom').value;
    const to = $('#reportTo').value;
    const department = $('#reportDepartment').value;
    reportComplaints = complaints.filter((item) => {
      const submitted = item.createdAt.slice(0, 10);
      return (!from || submitted >= from) && (!to || submitted <= to)
        && (!department || item.department === department);
    });
    const countBy = (key) => reportComplaints.reduce((counts, item) => {
      counts[item[key]] = (counts[item[key]] || 0) + 1;
      return counts;
    }, {});
    const durations = reportComplaints
      .filter((item) => item.status === 'Resolved' && item.resolvedAt)
      .map((item) => Date.parse(item.resolvedAt) - Date.parse(item.createdAt));
    report = {
      total: reportComplaints.length,
      byStatus: countBy('status'),
      byCategory: countBy('category'),
      byDepartment: countBy('department'),
      resolvedCount: durations.length,
      averageResolutionHours: durations.length
        ? Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length / 3600000 * 10) / 10
        : null
    };
    renderAnalytics();
    return;
  }
  $('#responseTargetNotice').textContent = 'Loading the filtered report…';
  const query = buildReportQuery();
  const suffix = query ? `?${query}` : '';
  const [result, list] = await Promise.all([api(`/api/reports${suffix}`), api(`/api/complaints${suffix}`)]);
  report = result;
  reportComplaints = list;
  renderAnalytics();
}

function renderAnalytics() {
  if (!report) return;
  const unresolved = report.total - (report.byStatus.Resolved || 0);
  const overdue = reportComplaints.filter(isOverdue).length;
  const summary = [
    ['Reports', report.total, '▤'],
    ['Unresolved', unresolved, '◷'],
    ['Overdue', overdue, '!'],
    ['Resolved', report.byStatus.Resolved || 0, '✓'],
    ['Avg. resolution', report.averageResolutionHours === null ? '—' : `${report.averageResolutionHours}h`, '↻']
  ];
  $('#analyticsStats').innerHTML = summary.map(([label, count, icon]) => `<div class="stat"><div class="stat-top">${label}<span class="stat-icon">${icon}</span></div><div class="stat-num">${count}</div><div class="stat-note">${label === 'Avg. resolution' ? `${report.resolvedCount} resolved complaints with dates` : 'Within selected date range'}</div></div>`).join('');
  chartRows('#analyticsDeptBars', Object.entries(report.byDepartment).sort((a, b) => b[1] - a[1]));
  chartRows('#analyticsCategoryBars', Object.entries(report.byCategory).sort((a, b) => b[1] - a[1]));
  chartRows('#analyticsStatusBars', Object.entries(report.byStatus).sort((a, b) => b[1] - a[1]));
  const priority = reportComplaints.filter((item) => item.status !== 'Resolved')
    .sort((a, b) => Number(isOverdue(b)) - Number(isOverdue(a)) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
  $('#priorityRows').innerHTML = priority.length
    ? priority.map((item) => row(item, true)).join('')
    : '<tr><td colspan="7"><div class="empty"><strong>Queue is clear</strong>No unresolved complaints match the selected filters.</div></td></tr>';
  $('#responseTargetNotice').textContent = `Overdue means no department response was recorded within ${meta.responseTargetHours} hours of submission. Average resolution uses resolved complaints with recorded dates.`;
}

function exportRows(rows, format) {
  const columns = ['id', 'title', 'category', 'department', 'location', 'status', 'createdAt', 'updatedAt'];
  const safeRows = rows.map((item) => Object.fromEntries(columns.map((key) => [key, item[key] ?? ''])));
  let content;
  let mime;
  let filename;
  if (format === 'json') {
    content = JSON.stringify(safeRows, null, 2);
    mime = 'application/json';
    filename = 'resolvetrack-filtered-report.json';
  } else {
    const quote = (value) => {
      const text = String(value);
      const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    content = [columns.join(','), ...safeRows.map((item) => columns.map((key) => quote(item[key])).join(','))].join('\r\n');
    mime = 'text/csv;charset=utf-8';
    filename = 'resolvetrack-filtered-report.csv';
  }
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  toast(`${format.toUpperCase()} report exported. Contact details and evidence are excluded.`);
}

function renderDepartments() {
  const definitions = [
    ['Municipal Corporation', 'Garbage collection', 'Collection misses, overflowing bins, waste pickup.', '♻️'],
    ['Municipal / Public Works', 'Road damage', 'Potholes, damaged footpaths, unsafe road surfaces.', '🛣️'],
    ['Electricity / Local Authority', 'Streetlight', 'Streetlights out, damaged poles, public-area lighting.', '💡'],
    ['Water Supply Department', 'Water leakage', 'Pipe leaks, water supply interruptions, public taps.', '💧'],
    ['Local Administration', 'Other civic issue', 'Issues that need manual review and correct routing.', '🏛️']
  ];
  $('#departmentCards').innerHTML = definitions.map(([name, category, description, icon]) => {
    const count = complaints.filter((item) => item.department === name).length;
    return `<div class="dept-card"><div class="quick-icon">${icon}</div><h3>${esc(name)}</h3><p>${esc(description)}</p><div class="dept-metrics"><span>Suggested category: <strong>${esc(category)}</strong></span><strong>${count} report${count === 1 ? '' : 's'}</strong></div></div>`;
  }).join('');
}

function renderMap() {
  $('#mapLegend').innerHTML = complaints.length
    ? complaints.slice(0, 6).map((item) => `<div class="quick-card" style="cursor:default"><div class="quick-icon">📍</div><strong>${esc(item.title)}</strong><p>${esc(item.location)} · ${esc(item.status)}</p><p>${esc(item.id)}</p></div>`).join('')
    : '<div class="empty">No complaints to display yet.</div>';
}

function analyzeComplaint() {
  const raw = $('#aiText').value.trim();
  const text = raw.toLowerCase();
  if (!raw) return toast('Enter a complaint description first.');
  let category = 'Other';
  const rules = [
    [/garbage|waste|rubbish|trash|bin|collection/, 'Garbage collection'],
    [/pothole|road|footpath|pavement|crack/, 'Road damage'],
    [/street.?light|lamp post|dark road|lighting/, 'Streetlight'],
    [/water|leak|pipe|drainage|burst pipe/, 'Water leakage']
  ];
  for (const [pattern, match] of rules) {
    if (pattern.test(text)) {
      category = match;
      break;
    }
  }
  const department = deptMap[category] || deptMap.Other;
  const duplicate = complaints.find((item) => item.title.toLowerCase().split(' ')
    .some((word) => word.length > 4 && text.includes(word)) && item.status !== 'Resolved');
  const checklist = category === 'Water leakage' ? 'Add a photo of the leak and a nearby landmark.'
    : category === 'Streetlight' ? 'Include the pole number or nearest landmark, if visible.'
      : category === 'Road damage' ? 'Include a photo from a safe location and the nearest cross street.'
        : category === 'Garbage collection' ? 'Include the collection point and date last serviced, if known.'
          : 'Include a clear location and concise description.';
  $('#aiResult').style.display = 'block';
  $('#aiResult').innerHTML = `<strong>Suggested category: ${esc(category)}</strong><p>Suggested department: <strong>${esc(department)}</strong></p><p>Evidence checklist: ${esc(checklist)}</p>${duplicate ? `<p>Possible similar open report: <strong>${esc(duplicate.id)} — ${esc(duplicate.title)}</strong>.</p>` : ''}<button class="btn btn-primary btn-small" id="useSuggestion" type="button">Use suggestion in the form</button><p class="small-muted">Rule-based suggestion only. Verify before submitting.</p>`;
  $('#useSuggestion').onclick = () => {
    openModal();
    $('#category').value = category;
    $('#description').value = raw;
    $('#location').value = $('#aiLocation').value.trim();
    $('#title').value = raw.split(/[.!?\n]/)[0].slice(0, 95);
  };
}

function updateChatAvailability() {
  const liveAI = !staticDemo && Boolean(meta.assistant?.available);
  $('#chatInput').disabled = false;
  $('#sendChatBtn').disabled = false;
  $('#chatNotice').textContent = staticDemo
    ? 'This file preview uses local replies. For question-specific Gemini answers, set GEMINI_API_KEY on the server and open the app through that server.'
    : liveAI
      ? 'Live AI replies are guidance only. Do not share names, contact details, passwords, or verification codes.'
      : 'Gemini is not configured. Set GEMINI_API_KEY on the server for question-specific replies; local replies still work.';
  $('#chatPrivacyNote').textContent = liveAI
    ? 'Messages are sent to the configured AI provider. A maximum of 10 requests per minute is allowed.'
    : 'Local replies stay in this browser and are not sent to an AI provider.';
}

function getLocalAssistantReply(text) {
  const normalized = text.toLowerCase();
  if (/\b(emergency|urgent|danger|life.?threatening|fire|injured|injury)\b/.test(normalized)) {
    return 'If anyone is in immediate danger, contact your local emergency services now. For a non-emergency civic issue, share the general location, what happened, and when it started; avoid posting personal details.';
  }
  if (/\b(hello|hi|hey|good morning|good evening)\b/.test(normalized) && normalized.length < 60) {
    return 'Hi! Tell me what local issue you are dealing with. I can help you identify a category and write a clear report with its location, when it began, and its impact.';
  }

  const categories = [
    [/water|leak|pipe|tap/, 'Water leakage', 'Describe where the leak is and whether it is continuous. A photo from a safe place and a nearby landmark can help.'],
    [/pothole|road|footpath|pavement|sidewalk/, 'Road damage', 'Describe the damage and nearest cross street. If safe, include a photo taken away from traffic.'],
    [/street.?light|lamp.?post|dark road|lighting/, 'Streetlight', 'Include the nearest landmark and pole number if visible. Mention whether the light is out or damaged.'],
    [/garbage|waste|rubbish|trash|bin|collection/, 'Garbage collection', 'Include the collection point and when it was last serviced, if known.'],
    [/noise|loud music|disturbance/, 'Noise', 'Note the general location, time, and how often it happens. Avoid confronting anyone if it feels unsafe.'],
    [/smell|odor|odour|stench/, 'Bad smell', 'Describe the general location, when it occurs, and any likely source you can safely identify.']
  ];
  const match = categories.find(([pattern]) => pattern.test(normalized));
  if (match) {
    const [, category, guidance] = match;
    return `This sounds like ${category}. ${guidance} In your report, include what happened, where it is, and when you noticed it. The category and routing are suggestions; please verify them before submitting.`;
  }
  return 'I can help you prepare a clear complaint. Include what happened, the general location, when it started, and how it affects people. What kind of issue are you reporting? Please leave out names, phone numbers, passwords, and verification codes.';
}

function appendChatMessage(role, text, pending = false) {
  const message = document.createElement('div');
  message.className = `chat-message ${role}${pending ? ' pending' : ''}`;
  message.textContent = text;
  $('#chatMessages').append(message);
  $('#chatMessages').scrollTop = $('#chatMessages').scrollHeight;
  return message;
}

async function sendChatMessage(event) {
  event.preventDefault();
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text || input.disabled) return;

  const userMessage = { role: 'user', content: text };
  chatHistory.push(userMessage);
  appendChatMessage('user', text);
  input.value = '';
  input.disabled = true;
  $('#sendChatBtn').disabled = true;
  const pending = appendChatMessage('assistant', 'Thinking…', true);
  try {
    let reply;
    if (!staticDemo && meta.assistant?.available) {
      try {
        const result = await api('/api/ai/chat', {
          method: 'POST',
          body: JSON.stringify({ messages: chatHistory.slice(-10) })
        });
        reply = result.reply;
      } catch (error) {
        if (error.status === 401) {
          chatHistory.pop();
          pending.remove();
          showError(error);
          return;
        }
        reply = `Live AI is unavailable, so here is local guidance instead: ${getLocalAssistantReply(text)}`;
        showError(error);
      }
    } else {
      reply = getLocalAssistantReply(text);
    }
    chatHistory.push({ role: 'assistant', content: reply });
    pending.remove();
    appendChatMessage('assistant', reply);
  } finally {
    updateChatAvailability();
    if (!$('#chatInput').disabled) $('#chatInput').focus();
  }
}

async function loadNotifications() {
  if (!currentUser) return;
  const notifications = await api('/api/notifications');
  const unread = notifications.filter((item) => !item.readAt).length;
  $('#notificationCount').textContent = unread;
  $('#notificationCount').hidden = unread === 0;
  $('#notificationPanel').innerHTML = notifications.length
    ? notifications.map((item) => `<button class="notification-item ${item.readAt ? '' : 'unread'}" data-notification-id="${esc(item.id)}" data-complaint-id="${esc(item.complaintId || '')}">${esc(item.message)}<div class="sub">${fmt(item.createdAt)}</div></button>`).join('')
    : '<p class="small-muted">No notifications yet.</p>';
}

function populateDepartmentFilter() {
  const select = $('#reportDepartment');
  select.innerHTML = '<option value="">All departments</option>';
  meta.departments.forEach((department) => {
    const option = document.createElement('option');
    option.value = department;
    option.textContent = department;
    select.append(option);
  });
  if (currentUser.role === 'staff') {
    select.value = currentUser.department;
    select.disabled = true;
  }
}

function updatePasswordRules(input) {
  const list = document.querySelector(`.password-rules[data-for="${input.id}"]`);
  if (!list) return;
  const value = input.value;
  const checks = {
    length: value.length >= 8,
    upper: /[A-Z]/.test(value),
    lower: /[a-z]/.test(value),
    number: /[0-9]/.test(value),
    special: /[^A-Za-z0-9]/.test(value)
  };
  Object.entries(checks).forEach(([rule, met]) => {
    const item = list.querySelector(`[data-rule="${rule}"]`);
    item.dataset.met = String(met);
    item.setAttribute('aria-label', `${item.textContent}: ${met ? 'met' : 'not met'}`);
  });
}

function localCodeMessage(message, code) {
  return code ? `${message} Local testing code: ${code}.` : message;
}

function authProviderStatus(channel) {
  const provider = meta.verification?.[channel];
  if (!provider?.available) return `${channel === 'email' ? 'Email' : 'SMS'} delivery is currently unavailable; no code was sent.`;
  if (provider.mode === 'local-test') return 'Local testing mode is active; codes are shown in this browser and are not delivered.';
  return '';
}

function renderAuthCodeStep(step, email, password, message, code) {
  if (step === 'admin') {
    $('#adminVerifyEmail').value = email;
    $('#adminVerifyCode').value = code || '';
  } else {
    $('#verifyEmail').value = email;
    $('#verifyPassword').value = password || '';
    $('#verifyCode').value = code || '';
  }
  setAuthStep(step);
  showAuthMessage(localCodeMessage(message, code));
  (step === 'admin' ? $('#adminVerifyCode') : $('#verifyCode')).focus();
}

async function finishSignIn(result) {
  currentUser = result.user;
  clearSensitiveAuthFields();
  $('#authError').hidden = true;
  await loadWorkspace();
  populateDepartmentFilter();
  toast('Signed in successfully.');
}

async function authenticate(url, form) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(form));
  try {
    const result = await api(url, { method: 'POST', body: JSON.stringify(data) });
    $('#authError').hidden = true;
    if (url.endsWith('/register')) {
      renderAuthCodeStep('verifyEmail', data.email, data.password, result.message, result.localCode);
    } else if (result.requiresEmailVerification) {
      renderAuthCodeStep('verifyEmail', result.email || data.email, data.password, result.message, result.localCode);
    } else if (result.requiresCode) {
      renderAuthCodeStep('admin', data.email, '', result.message, result.localCode);
    } else {
      await finishSignIn(result);
    }
  } catch (error) {
    if (error.body?.accountCreated) {
      renderAuthCodeStep(
        'verifyEmail',
        error.body.email || data.email,
        data.password,
        'Your account was saved. Email delivery is currently unavailable; check provider setup, then resend the code.',
        null
      );
      return;
    }
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function loadAccount() {
  const data = await api('/api/account');
  const emailStatus = meta.verification?.email;
  const smsStatus = meta.verification?.sms;
  const emailLabel = emailStatus?.mode === 'local-test'
    ? 'Email: local testing mode (codes are shown only on localhost; no email is sent).'
    : emailStatus?.available ? 'Email verification and delivery provider is available.' : 'Email provider is not configured or available; email verification and alerts will not be sent.';
  const smsLabel = smsStatus?.available
    ? 'SMS provider is available.'
    : 'SMS provider is not configured or available; phone verification and SMS alerts will not be sent.';
  $('#providerNotice').textContent = `${emailLabel} ${smsLabel}`;
  const account = data.account;
  const verified = (value, date) => `${esc(value || 'Not added')} · ${date ? 'verified' : 'not verified'}`;
  $('#accountContacts').innerHTML = `
    <p><strong>Primary email:</strong> ${verified(account.email, account.emailVerifiedAt)}</p>
    <p><strong>Primary phone:</strong> ${verified(account.phone, account.phoneVerifiedAt)}</p>
    <p><strong>Backup email:</strong> ${verified(account.backupEmail, account.backupEmailVerifiedAt)}</p>
    <p><strong>Backup phone:</strong> ${verified(account.backupPhone, account.backupPhoneVerifiedAt)}</p>`;
  $('#emailVisible').checked = account.emailVisibleToStaff;
  $('#phoneVisible').checked = account.phoneVisibleToStaff;
  $('#notifyEmail').checked = account.notifyEmail;
  $('#notifySms').checked = account.notifySms;
  $('#activeSessions').innerHTML = data.sessions.length
    ? data.sessions.map((session) => `<div class="session-row"><span><strong>${session.current ? 'This device' : 'Active device'}</strong><br><span class="small-muted">${esc(session.userAgent || 'Unknown browser')} · signed in ${fmt(session.createdAt)}</span></span>${session.current ? '' : `<button class="btn btn-secondary btn-small" type="button" data-revoke-session="${esc(session.id)}">Sign out</button>`}</div>`).join('')
    : '<p class="small-muted">No active sessions.</p>';
  $('#revokeOtherSessions').hidden = data.sessions.length < 2;
  $('#securityEvents').innerHTML = data.securityEvents.length
    ? data.securityEvents.map((event) => `<div class="event"><div class="event-title">${esc(event.description)}</div><div class="event-time">${fmt(event.createdAt)}</div></div>`).join('')
    : '<p class="small-muted">No recent security events.</p>';
}

$('#emailVerifyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify(data) });
    if (result.requiresCode) renderAuthCodeStep('admin', data.email, '', result.message, result.localCode);
    else await finishSignIn(result);
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('#adminVerifyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await finishSignIn(await api('/api/auth/verify-admin', { method: 'POST', body: JSON.stringify(data) }));
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('#resendVerification').addEventListener('click', async () => {
  try {
    const result = await api('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email: $('#verifyEmail').value })
    });
    $('#verifyCode').value = result.localCode || '';
    const availability = result.deliveryAvailable ? '' : ' Email delivery is currently unavailable; no code was sent.';
    showAuthMessage(`${localCodeMessage(result.message, result.localCode)}${availability}`);
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  }
});

$('#resetRequestForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api('/api/auth/reset/request', { method: 'POST', body: JSON.stringify(data) });
    $('#resetVerifyContact').value = data.contact;
    $('#resetCode').value = result.localCode || '';
    setAuthStep('resetVerify');
    const channel = data.contact.includes('@') ? 'email' : 'sms';
    const availability = authProviderStatus(channel);
    showAuthMessage(`${localCodeMessage(result.message, result.localCode)} ${availability}`);
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  }
});

$('#resetVerifyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api('/api/auth/reset/verify', { method: 'POST', body: JSON.stringify(data) });
    resetToken = result.resetToken;
    setAuthStep('resetComplete');
    showAuthMessage('Recovery method verified. Choose a new password.');
    $('#resetNewPassword').focus();
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  }
});

$('#resetCompleteForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await api('/api/auth/reset/complete', {
      method: 'POST',
      body: JSON.stringify({ resetToken, password: $('#resetNewPassword').value })
    });
    resetToken = '';
    $('#resetCompleteForm').reset();
    updatePasswordRules($('#resetNewPassword'));
    $('#loginEmail').value = $('#resetVerifyContact').value.includes('@') ? $('#resetVerifyContact').value : '';
    setAuthStep('login');
    showAuthMessage(result.message);
  } catch (error) {
    $('#authError').textContent = error.message;
    $('#authError').hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('#accountContactForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const result = await api('/api/account/contact/request', { method: 'POST', body: JSON.stringify(data) });
    $('#contactCurrentPassword').value = '';
    const verifyForm = $('#accountContactVerifyForm');
    verifyForm.dataset.type = data.type;
    verifyForm.dataset.value = data.value;
    verifyForm.hidden = false;
    $('#accountContactCode').value = result.localCode || '';
    const channel = data.type.endsWith('email') ? 'email' : 'sms';
    showAccountFeedback(`${localCodeMessage(result.message, result.localCode)} ${authProviderStatus(channel)}`);
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
});

$('#accountContactVerifyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api('/api/account/contact/verify', {
      method: 'POST',
      body: JSON.stringify({
        type: form.dataset.type,
        value: form.dataset.value,
        code: $('#accountContactCode').value
      })
    });
    form.reset();
    form.hidden = true;
    $('#accountContactForm').reset();
    await loadAccount();
    showAccountFeedback('Contact method verified and saved.');
    toast('Contact verified and saved.');
  } catch (error) {
    showError(error);
  }
});

$('#preferencesForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = {
    emailVisibleToStaff: $('#emailVisible').checked,
    phoneVisibleToStaff: $('#phoneVisible').checked,
    notifyEmail: $('#notifyEmail').checked,
    notifySms: $('#notifySms').checked
  };
  try {
    await api('/api/account/preferences', { method: 'PUT', body: JSON.stringify(data) });
    toast('Privacy and notification preferences saved.');
  } catch (error) {
    showError(error);
  }
});

$('#changePasswordForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    const result = await api('/api/account/password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: $('#currentPassword').value,
        newPassword: $('#newAccountPassword').value
      })
    });
    form.reset();
    updatePasswordRules($('#newAccountPassword'));
    await loadAccount();
    toast(result.message);
  } catch (error) {
    showError(error);
  }
});

$('#revokeOtherSessions').addEventListener('click', async () => {
  if (!window.confirm('Sign out all other devices?')) return;
  try {
    const result = await api('/api/sessions/revoke-others', { method: 'POST', body: '{}' });
    await loadAccount();
    toast(`${result.revoked} other session${result.revoked === 1 ? '' : 's'} signed out.`);
  } catch (error) {
    showError(error);
  }
});

$('#activeSessions').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-revoke-session]');
  if (!button || !window.confirm('Sign out this device?')) return;
  try {
    await api(`/api/sessions/${encodeURIComponent(button.dataset.revokeSession)}`, { method: 'DELETE' });
    await loadAccount();
    toast('Session signed out.');
  } catch (error) {
    showError(error);
  }
});

$$('.nav button[data-view]').forEach((button) => button.addEventListener('click', () => go(button.dataset.view)));
$$('[data-goto]').forEach((button) => button.addEventListener('click', () => go(button.dataset.goto)));
$('#newComplaintBtn').addEventListener('click', openModal);
$('#newComplaintBtn2').addEventListener('click', openModal);
$('#navNew').addEventListener('click', openModal);
$('#closeModal').addEventListener('click', closeModal);
$('#cancelModal').addEventListener('click', closeModal);
$('#complaintModal').addEventListener('click', (event) => {
  if (event.target === $('#complaintModal')) closeModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeModal();
    $('#notificationPanel').hidden = true;
    $('#notificationsBtn').setAttribute('aria-expanded', 'false');
  }
});
$('#complaintForm').addEventListener('submit', submitComplaint);
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-open-id]');
  if (button) openDetail(button.dataset.openId);
});
$('#searchInput').addEventListener('input', renderAll);
$('#statusFilter').addEventListener('change', renderAll);
$('#categoryFilter').addEventListener('change', renderAll);
$('#trackBtn').addEventListener('click', trackComplaint);
$('#trackInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') trackComplaint();
});
$('#backBtn').addEventListener('click', () => go('complaints'));
$('#analyzeBtn').addEventListener('click', analyzeComplaint);
$('#chatForm').addEventListener('submit', sendChatMessage);
$('#clearChatBtn').addEventListener('click', () => {
  chatHistory = [];
  $('#chatMessages').replaceChildren();
  appendChatMessage('assistant', 'Hi! Tell me about the local issue and I can help you describe it clearly.');
});
$('#analyticsExport').addEventListener('click', () => exportRows(reportComplaints, 'csv'));
$('#exportBtn').addEventListener('click', async () => {
  try {
    await loadAnalytics();
    exportRows(reportComplaints, 'json');
  } catch (error) {
    showError(error);
  }
});
$('#applyReportFilters').addEventListener('click', () => loadAnalytics().catch(showError));
$('#clearReportFilters').addEventListener('click', () => {
  $('#reportFrom').value = '';
  $('#reportTo').value = '';
  if (currentUser.role !== 'staff') $('#reportDepartment').value = '';
  loadAnalytics().catch(showError);
});
$('#notificationsBtn').addEventListener('click', async () => {
  const panel = $('#notificationPanel');
  panel.hidden = !panel.hidden;
  $('#notificationsBtn').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) {
    try {
      await loadNotifications();
    } catch (error) {
      showError(error);
    }
  }
});
$('#notificationPanel').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-notification-id]');
  if (!button) return;
  try {
    await api(`/api/notifications/${encodeURIComponent(button.dataset.notificationId)}/read`, { method: 'PATCH', body: '{}' });
    await loadNotifications();
    if (button.dataset.complaintId) await openDetail(button.dataset.complaintId);
  } catch (error) {
    showError(error);
  }
});
$('#logoutBtn').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
  } catch (error) {
    if (error.status !== 401) toast(error.message);
  }
  showAuth();
});
$('#themeToggle').addEventListener('click', () => {
  document.body.classList.toggle('dark');
  $('#themeToggle').textContent = document.body.classList.contains('dark') ? '☀' : '☾';
});
$('#authSwitch').addEventListener('click', () => {
  if (!['login', 'register'].includes(authStep)) {
    clearSensitiveAuthFields();
    setAuthStep('login');
    $('#loginEmail').focus();
    return;
  }
  const registering = authStep === 'login';
  setAuthStep(registering ? 'register' : 'login');
  (registering ? $('#registerName') : $('#loginEmail')).focus();
});
$('#loginForm').addEventListener('submit', (event) => {
  event.preventDefault();
  authenticate('/api/auth/login', event.currentTarget);
});
$('#registerForm').addEventListener('submit', (event) => {
  event.preventDefault();
  authenticate('/api/auth/register', event.currentTarget);
});
$('#staticDemoLoginForm').addEventListener('submit', signInToStaticDemo);
$('#openDemoBtn').addEventListener('click', enterStaticDemo);
$('#forgotPassword').addEventListener('click', () => {
  setAuthStep('resetRequest');
  $('#resetContact').focus();
});
$$('[data-toggle-password]').forEach((button) => button.addEventListener('click', () => {
  const input = document.getElementById(button.dataset.togglePassword);
  const showing = input.type === 'password';
  input.type = showing ? 'text' : 'password';
  button.textContent = showing ? 'Hide' : 'Show';
  button.setAttribute('aria-label', `${showing ? 'Hide' : 'Show'} password`);
  button.setAttribute('aria-pressed', String(showing));
}));
$$('.password-rules').forEach((list) => {
  const input = document.getElementById(list.dataset.for);
  input.addEventListener('input', () => updatePasswordRules(input));
  updatePasswordRules(input);
});
$('#contactType').addEventListener('change', () => {
  const isEmail = $('#contactType').value.endsWith('email');
  $('#contactValue').type = isEmail ? 'email' : 'tel';
  $('#contactValue').placeholder = isEmail ? 'name@example.com' : '+15551234567';
  $('#contactValue').autocomplete = isEmail ? 'email' : 'tel';
});

$('#reportDepartment').addEventListener('change', () => loadAnalytics().catch(showError));
setInterval(() => {
  if (!staticDemo && currentUser && !document.hidden) {
    loadNotifications().catch(showError);
    if (currentView !== 'detail') refreshComplaints().then(() => {
      renderStats();
      if (currentView === 'complaints') renderAll();
    }).catch(showError);
  }
}, 30000);

(async function initialize() {
  if (staticDemo || location.protocol === 'file:') {
    staticDemo = true;
    enterStaticDemo();
    return;
  }
  try {
    const serverMeta = await api('/api/meta');
    if (!serverMeta || !Array.isArray(serverMeta.categories)) {
      throw new Error('The server API is unavailable.');
    }
    meta = serverMeta;
    staticDemo = false;
    await loadWorkspace();
    populateDepartmentFilter();
  } catch (error) {
    if (error.status === 401) {
      staticDemo = false;
      showAuth();
    } else {
      staticDemo = false;
      showAuth(`Could not connect to the website server: ${error.message}. Start the server and reload this page.`);
    }
  }
}());
