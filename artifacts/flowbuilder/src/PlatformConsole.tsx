import { useEffect, useMemo, useState, type CSSProperties, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, Building2, Check, ChevronDown, CircleAlert, Clock3, Database, Globe2, Layers3, LoaderCircle,
  LogOut, Mail, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, Search, Shield, Users, Workflow, X,
} from 'lucide-react';
import {
  getGetPlatformCompanyQueryKey, getListPlatformAuditEventsQueryKey, getListPlatformCompaniesQueryKey,
  useCreatePlatformCompany, useGetPlatformSession, useListPlatformAuditEvents, useListPlatformCompanies,
  useResendPlatformCompanyInvitation, useRetryPlatformCompanyProvisioning, useUpdatePlatformCompany,
} from '@workspace/api-client-react';
import type { PlatformCompany, PlatformCompanyInput, PlatformCompanyUpdate } from '@workspace/api-client-react';

// The platform administration console: a separate area from the company
// workspaces, for FlowBuilder's own administrators. Each company created here
// gets its own database.

type Plan = PlatformCompany['plan'];
type CompanyForm = {
  name: string; slug: string; adminName: string; adminEmail: string; plan: Plan;
  memberLimit: string; requestLimit: string; logoUrl: string; primaryColor: string; customDomain: string;
};
type FormErrors = Partial<Record<keyof CompanyForm, string>>;

const emptyForm: CompanyForm = {
  name: '', slug: '', adminName: '', adminEmail: '', plan: 'starter', memberLimit: '20',
  requestLimit: '10000', logoUrl: '', primaryColor: '', customDomain: '',
};
const plans: Array<{ value: Plan; label: string; detail: string }> = [
  { value: 'starter', label: 'Starter', detail: 'For a team getting organized' },
  { value: 'professional', label: 'Professional', detail: 'For growing operations' },
  { value: 'enterprise', label: 'Enterprise', detail: 'For complex organizations' },
];
const statusLabels: Record<PlatformCompany['status'], string> = {
  provisioning: 'Setting up', active: 'Active', suspended: 'Suspended', failed: 'Setup failed',
};

function cx(...parts: Array<string | false | undefined>) { return parts.filter(Boolean).join(' '); }
export function slugFromName(name: string) {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
}
function errorText(error: unknown) {
  const data = error && typeof error === 'object' && 'data' in error ? (error as { data?: unknown }).data : undefined;
  if (data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string') return (data as { error: string }).error;
  if (error instanceof Error && error.message) return error.message;
  return 'The change could not be saved. Your entries are still here—please try again.';
}
function formatDate(value: string | null | undefined, withTime = false) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '—' : new Intl.DateTimeFormat('en', withTime
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}
function validate(form: CompanyForm, creating: boolean): FormErrors {
  const errors: FormErrors = {};
  if (form.name.trim().length < 2) errors.name = 'Enter a company name with at least 2 characters.';
  if (creating) {
    const slug = form.slug.trim() || slugFromName(form.name);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) errors.slug = 'Use lowercase letters, numbers, and hyphens (up to 40).';
    if (form.adminName.trim().length < 2) errors.adminName = 'Enter the first admin’s name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.adminEmail.trim())) errors.adminEmail = 'Enter a valid email address.';
  }
  for (const key of ['memberLimit', 'requestLimit'] as const) {
    const value = Number(form[key]);
    if (!Number.isInteger(value) || value < 1) errors[key] = 'Set a whole-number limit of at least 1.';
  }
  const logo = form.logoUrl.trim();
  if (logo && !isHttpsUrl(logo)) errors.logoUrl = 'Use a complete https:// URL.';
  const domain = form.customDomain.trim();
  if (domain && !/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/.test(domain)) {
    errors.customDomain = 'Enter a domain such as approvals.company.com.';
  }
  if (form.primaryColor.trim() && !/^#[0-9a-fA-F]{6}$/.test(form.primaryColor.trim())) errors.primaryColor = 'Use a six-digit hex color, such as #397e63.';
  return errors;
}
function isHttpsUrl(value: string) {
  try { return new URL(value).protocol === 'https:'; }
  catch { return false; }
}

function UsageMeter({ label, used, limit, icon }: { label: string; used: number | null; limit: number; icon: ReactNode }) {
  const ratio = used !== null && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const exceeded = used !== null && used > limit;
  return <div className="pa-usage">
    <div className="pa-usage-top"><span className="pa-usage-label">{icon}{label}</span><span className={cx('pa-usage-numbers', exceeded && 'is-over')}>{used === null ? '—' : used.toLocaleString()} <i>/</i> {limit.toLocaleString()}</span></div>
    <div className="pa-track" role="meter" aria-label={`${label} usage`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used ?? 0}>
      <span className={cx(exceeded && 'is-over')} style={{ width: `${ratio}%` }} />
    </div>
  </div>;
}

function StatusTag({ status }: { status: PlatformCompany['status'] }) {
  return <span className={`pa-status-tag status-${status}`}>{status === 'provisioning' ? <LoaderCircle className="pa-spin" size={11} /> : <i />}{statusLabels[status]}</span>;
}

function useRefreshCompanies() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: getListPlatformCompaniesQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getListPlatformAuditEventsQueryKey() });
  };
}

function CompanyDialog({ company, onClose, onSaved }: { company?: PlatformCompany; onClose: () => void; onSaved: (message: string) => void }) {
  const create = useCreatePlatformCompany();
  const update = useUpdatePlatformCompany();
  const retry = useRetryPlatformCompanyProvisioning();
  const resend = useResendPlatformCompanyInvitation();
  const queryClient = useQueryClient();
  const creating = !company;
  const [form, setForm] = useState<CompanyForm>(() => company ? {
    ...emptyForm, name: company.name, slug: company.slug, plan: company.plan, memberLimit: String(company.memberLimit),
    requestLimit: String(company.requestLimit), logoUrl: company.branding.logoUrl || '',
    primaryColor: company.branding.primaryColor || '', customDomain: company.branding.customDomain || '',
  } : emptyForm);
  const [errors, setErrors] = useState<FormErrors>({});
  const [serverError, setServerError] = useState('');
  const busy = create.isPending || update.isPending || retry.isPending || resend.isPending;
  const slugPreview = form.slug.trim() || slugFromName(form.name);
  const set = (key: keyof CompanyForm, value: string) => {
    setForm(current => ({ ...current, [key]: value }));
    setErrors(current => ({ ...current, [key]: undefined }));
    setServerError('');
  };
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [busy, onClose]);
  const onError = (error: unknown) => setServerError(errorText(error));
  const afterAction = (message: string) => (updated: PlatformCompany) => {
    queryClient.setQueryData(getGetPlatformCompanyQueryKey(updated.id), updated);
    onSaved(message);
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors = validate(form, creating);
    setErrors(nextErrors);
    setServerError('');
    if (Object.keys(nextErrors).length) return;
    const branding = {
      logoUrl: form.logoUrl.trim() || null,
      primaryColor: form.primaryColor.trim() || null,
      customDomain: form.customDomain.trim().toLowerCase() || null,
    };
    if (creating) {
      const data: PlatformCompanyInput = {
        name: form.name.trim(), slug: slugPreview, adminName: form.adminName.trim(), adminEmail: form.adminEmail.trim(),
        plan: form.plan, memberLimit: Number(form.memberLimit), requestLimit: Number(form.requestLimit), branding,
      };
      create.mutate({ data }, { onSuccess: afterAction(`${data.name} created. Its database is being set up.`), onError });
    } else {
      const data: PlatformCompanyUpdate = {
        name: form.name.trim(), plan: form.plan, memberLimit: Number(form.memberLimit), requestLimit: Number(form.requestLimit), branding,
      };
      update.mutate({ companyId: company.id, data }, { onSuccess: afterAction('Company changes saved.'), onError });
    }
  }
  const field = (key: keyof CompanyForm, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}, hint?: ReactNode) => (
    <label className="pa-field" htmlFor={`company-${key}`}>
      <span>{label}</span>
      <input id={`company-${key}`} data-testid={`input-company-${key}`} value={form[key]} onChange={event => set(key, event.target.value)} aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? `error-${key}` : undefined} {...props} />
      {hint && <small>{hint}</small>}
      {errors[key] && <small className="pa-field-error" id={`error-${key}`}>{errors[key]}</small>}
    </label>
  );
  const canRetry = company && (company.status === 'failed' || company.status === 'provisioning');
  const canInvite = company && (company.status === 'active' || company.status === 'suspended');
  return <div className="pa-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="pa-dialog" role="dialog" aria-modal="true" aria-labelledby="pa-dialog-title">
      <header className="pa-dialog-head">
        <div className="pa-dialog-mark"><Building2 size={19} /></div>
        <div className="pa-dialog-title-wrap"><span className="pa-kicker">{creating ? 'NEW COMPANY' : 'COMPANY SETTINGS'}</span><h2 id="pa-dialog-title">{creating ? 'Create a company' : `Manage ${company.name}`}</h2><p>{creating ? 'FlowBuilder creates a dedicated database for the company and invites its first administrator.' : 'Plan, limits, branding, and the company’s database.'}</p></div>
        <button type="button" className="pa-icon-btn" aria-label="Close dialog" onClick={onClose} disabled={busy}><X size={18} /></button>
      </header>
      <form onSubmit={submit} noValidate>
        <div className="pa-dialog-body">
          {company && <div className="pa-db-card">
            <div className="pa-db-card-row"><span className="pa-db-icon"><Database size={16} /></span><div><b>{company.database.name}</b><small>Dedicated database · login role <code>{company.database.role}</code></small></div><StatusTag status={company.status} /></div>
            {company.provisioningError && <div className="pa-server-error" role="alert"><CircleAlert size={17} /><span>{company.provisioningError}</span></div>}
            <div className="pa-db-actions">
              {canRetry && <button type="button" className="pa-secondary-btn" disabled={busy} onClick={() => retry.mutate({ companyId: company.id }, { onSuccess: afterAction('Setup restarted.'), onError })} data-testid="button-retry-provisioning"><RotateCcw size={14} /> Retry setup</button>}
              {canInvite && <button type="button" className="pa-secondary-btn" disabled={busy} onClick={() => resend.mutate({ companyId: company.id }, { onSuccess: afterAction(`Invitation sent to ${company.adminEmail}.`), onError })} data-testid="button-resend-company-invite"><Mail size={14} /> {company.invitationSent ? 'Resend admin invitation' : 'Send admin invitation'}</button>}
              {company.status === 'active' && <button type="button" className="pa-secondary-btn pa-danger-btn" disabled={busy} onClick={() => { if (window.confirm(`Suspend ${company.name}? Its users will be unable to sign in to the workspace until you reactivate it. No data is deleted.`)) update.mutate({ companyId: company.id, data: { status: 'suspended' } }, { onSuccess: afterAction(`${company.name} suspended.`), onError }); }} data-testid="button-suspend-company"><Pause size={14} /> Suspend</button>}
              {company.status === 'suspended' && <button type="button" className="pa-secondary-btn" disabled={busy} onClick={() => update.mutate({ companyId: company.id, data: { status: 'active' } }, { onSuccess: afterAction(`${company.name} reactivated.`), onError })} data-testid="button-activate-company"><Play size={14} /> Reactivate</button>}
            </div>
            <small className="pa-db-admin">First admin: {company.adminName} · {company.adminEmail}</small>
          </div>}
          <div className="pa-form-section"><div className="pa-form-section-head"><span className="pa-section-index">01</span><div><b>Company</b><small>Identity and first point of contact</small></div></div>
            {field('name', 'Company name', { placeholder: 'Company name', autoComplete: 'organization', required: true })}
            {creating && field('slug', 'Short name', { placeholder: slugFromName(form.name) || 'acme', autoCapitalize: 'none', maxLength: 40 }, <>Used for the database name: <code>fb_{(slugPreview || 'acme').replace(/-/g, '_')}</code>. It cannot be changed later.</>)}
            {creating && <div className="pa-form-grid">{field('adminName', 'First admin name', { placeholder: 'Full name', autoComplete: 'name', required: true })}{field('adminEmail', 'Admin email', { placeholder: 'name@company.com', type: 'email', autoComplete: 'email', required: true })}</div>}
          </div>
          <div className="pa-form-section"><div className="pa-form-section-head"><span className="pa-section-index">02</span><div><b>Plan & capacity</b><small>Usage limits can be adjusted at any time</small></div></div>
            <label className="pa-field" htmlFor="company-plan"><span>Plan</span><div className="pa-select-wrap"><select id="company-plan" data-testid="select-company-plan" value={form.plan} onChange={event => set('plan', event.target.value)}>{plans.map(plan => <option key={plan.value} value={plan.value}>{plan.label} — {plan.detail}</option>)}</select><ChevronDown size={15} /></div></label>
            <div className="pa-form-grid">{field('memberLimit', 'Member limit', { type: 'number', min: 1, step: 1, inputMode: 'numeric' }, 'Maximum workspace members')}{field('requestLimit', 'Request limit', { type: 'number', min: 1, step: 1, inputMode: 'numeric' }, 'Maximum requests')}</div>
          </div>
          <div className="pa-form-section pa-last-section"><div className="pa-form-section-head"><span className="pa-section-index">03</span><div><b>White-label details</b><small>Optional identity settings for this company</small></div></div>
            {field('logoUrl', 'Logo URL', { type: 'url', placeholder: 'https://company.com/logo.svg' })}
            <div className="pa-form-grid pa-brand-grid">{field('primaryColor', 'Primary color', { placeholder: '#397e63', maxLength: 7 })}{field('customDomain', 'Custom domain', { placeholder: 'approvals.company.com', autoCapitalize: 'none' }, 'Metadata only; does not configure DNS routing.')}</div>
          </div>
          {serverError && <div className="pa-server-error" role="alert"><CircleAlert size={17} /><span>{serverError}</span></div>}
        </div>
        <footer className="pa-dialog-actions"><button type="button" className="pa-secondary-btn" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" className="pa-primary-btn" disabled={busy} data-testid={creating ? 'button-create-company-submit' : 'button-save-company'}>
          {busy ? <><LoaderCircle className="pa-spin" size={16} /> Working…</> : <>{creating ? <Plus size={16} /> : <Check size={16} />}{creating ? 'Create company and database' : 'Save changes'}</>}
        </button></footer>
      </form>
    </section>
  </div>;
}

function ActivityPanel() {
  const events = useListPlatformAuditEvents();
  const items = (events.data || []).slice(0, 12);
  return <section className="pa-directory pa-activity">
    <div className="pa-directory-head"><div><div className="pa-section-kicker">ACTIVITY</div><h2>Recent platform changes</h2><p>Who created, changed, or suspended a company, and when.</p></div></div>
    {events.isLoading ? <div className="pa-skeleton-list">{[0, 1].map(row => <div className="pa-skeleton-row" key={row}><span /><span /></div>)}</div>
      : !items.length ? <div className="pa-activity-empty">No platform activity yet.</div>
      : <ol className="pa-activity-list">{items.map(event => <li key={event.id}><span className="pa-activity-dot"><Activity size={12} /></span><div><b>{event.action}</b>{event.companyName && <> · {event.companyName}</>}<small>{event.detail && <>{event.detail} · </>}{event.actorEmail || 'System'} · {formatDate(event.createdAt, true)}</small></div></li>)}</ol>}
  </section>;
}

function CompaniesPage() {
  const refresh = useRefreshCompanies();
  const companiesQuery = useListPlatformCompanies({
    query: {
      queryKey: getListPlatformCompaniesQueryKey(),
      // Poll while a company's database is being set up.
      refetchInterval: query => query.state.data?.some(company => company.status === 'provisioning') ? 2500 : false,
    },
  });
  const [dialogCompany, setDialogCompany] = useState<PlatformCompany | null | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [notice, setNotice] = useState('');
  const companies = companiesQuery.data || [];
  const filtered = useMemo(() => companies.filter(company => {
    const term = search.trim().toLocaleLowerCase();
    return (company.name.toLocaleLowerCase().includes(term) || company.slug.includes(term) ||
      (company.branding.customDomain || '').toLocaleLowerCase().includes(term)) &&
      (statusFilter === 'all' || company.status === statusFilter);
  }), [companies, search, statusFilter]);
  const totalMembers = companies.reduce((sum, company) => sum + (company.memberCount ?? 0), 0);
  const activeCount = companies.filter(company => company.status === 'active').length;
  const attention = companies.filter(company => company.status === 'failed' || company.provisioningError).length;
  // Keep an open dialog in step with the latest polled status.
  const openCompany = dialogCompany ? companies.find(company => company.id === dialogCompany.id) ?? dialogCompany : dialogCompany;
  function saved(message: string) {
    setDialogCompany(undefined);
    setNotice(message);
    refresh();
    window.setTimeout(() => setNotice(''), 4200);
  }

  return <>
    <div className="pa-heading">
      <div><div className="pa-eyebrow"><span /> PLATFORM ADMINISTRATION</div><h1>Companies<span>.</span></h1><p>Create companies, each with its own dedicated database, and keep their capacity in view.</p></div>
      <button type="button" className="pa-primary-btn pa-create-btn" onClick={() => setDialogCompany(null)} data-testid="button-create-company"><Plus size={17} /> Create company</button>
    </div>
    <section className="pa-overview" aria-label="Platform overview">
      <div className="pa-overview-feature"><div className="pa-overview-label">COMPANIES <Building2 size={15} /></div><div className="pa-overview-value">{companiesQuery.isLoading ? <i className="pa-value-skeleton" /> : companies.length.toLocaleString()}</div><div className="pa-overview-foot">{activeCount} active · one database each</div><div className="pa-overview-stamp"><Layers3 size={15} /><span>DATABASE<br />PER COMPANY</span></div></div>
      <div className="pa-overview-stat"><div className="pa-overview-label">PEOPLE ACROSS COMPANIES <Users size={15} /></div><div className="pa-overview-value">{companiesQuery.isLoading ? <i className="pa-value-skeleton" /> : totalMembers.toLocaleString()}</div><div className="pa-stat-foot"><span className="pa-stat-dot green" />Current member count</div></div>
      <div className="pa-overview-stat"><div className="pa-overview-label">NEEDS ATTENTION <CircleAlert size={15} /></div><div className="pa-overview-value">{companiesQuery.isLoading ? <i className="pa-value-skeleton" /> : attention.toLocaleString()}</div><div className="pa-stat-foot"><span className="pa-stat-dot amber" />Failed setup or invitation</div></div>
    </section>
    <section className="pa-directory">
      <div className="pa-directory-head">
        <div><div className="pa-section-kicker">THE DIRECTORY</div><h2>Companies <span>{companiesQuery.isLoading ? '—' : String(companies.length).padStart(2, '0')}</span></h2><p>Status, database, plan, and usage for every company.</p></div>
        <div className="pa-tools">
          <label className="pa-search"><Search size={16} /><span className="pa-visually-hidden">Search companies</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a company" data-testid="input-company-search" /></label>
          <label className="pa-filter-label"><span className="pa-visually-hidden">Filter by status</span><select value={statusFilter} onChange={event => setStatusFilter(event.target.value)} data-testid="select-status-filter"><option value="all">All statuses</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><ChevronDown size={14} /></label>
        </div>
      </div>
      {companiesQuery.isLoading ? <div className="pa-skeleton-list" aria-label="Loading companies">{[0, 1, 2].map(row => <div className="pa-skeleton-row" key={row}><i /><span /><span /><span /></div>)}</div>
        : companiesQuery.isError ? <div className="pa-state pa-error-state" role="alert"><div className="pa-state-icon"><CircleAlert size={19} /></div><h3>Couldn’t reach the directory</h3><p>Company records are safe. Retry when the connection is ready.</p><button type="button" className="pa-secondary-btn" onClick={() => void companiesQuery.refetch()} data-testid="button-retry-companies"><RefreshCw size={15} /> Try again</button></div>
        : !filtered.length ? <div className="pa-state"><div className="pa-state-icon"><Building2 size={19} /></div><h3>{companies.length ? 'No companies match that search' : 'Ready for your first company'}</h3><p>{companies.length ? 'Try another name or status.' : 'Create a company to set up its database and invite its first administrator.'}</p>{companies.length ? <button type="button" className="pa-secondary-btn" onClick={() => { setSearch(''); setStatusFilter('all'); }}>Clear filters</button> : <button type="button" className="pa-primary-btn" onClick={() => setDialogCompany(null)}><Plus size={16} /> Create first company</button>}</div>
        : <div className="pa-table-wrap"><table className="pa-table"><thead><tr><th>COMPANY</th><th>STATUS</th><th>DATABASE</th><th>PLAN</th><th>MEMBERS</th><th>REQUESTS</th><th>CREATED</th><th><span className="pa-visually-hidden">Manage company</span></th></tr></thead>
          <tbody>{filtered.map((company, index) => <tr key={company.id} className="pa-tenant-row" style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }} data-testid={`row-company-${company.slug}`}>
            <td><div className="pa-tenant-identity"><span className="pa-monogram" style={{ '--tenant-color': company.branding.primaryColor || '#397e63' } as CSSProperties}>{company.branding.logoUrl ? <img src={company.branding.logoUrl} alt="" onError={event => { event.currentTarget.style.display = 'none'; }} /> : company.name.trim().slice(0, 1).toUpperCase()}</span><span className="pa-tenant-copy"><b>{company.name}</b><small>{company.branding.customDomain ? <><Globe2 size={11} />{company.branding.customDomain}</> : <>{company.adminEmail}</>}</small></span></div></td>
            <td><StatusTag status={company.status} />{company.provisioningError && company.status !== 'failed' && <small className="pa-row-warning">Invitation not sent</small>}</td>
            <td><span className="pa-db-name"><Database size={12} /><code>{company.database.name}</code></span></td>
            <td><span className={`pa-plan-tag plan-${company.plan}`}><i />{company.plan}</span></td>
            <td><UsageMeter label="Members" used={company.memberCount} limit={company.memberLimit} icon={<Users size={13} />} /></td>
            <td><UsageMeter label="Requests" used={company.requestCount} limit={company.requestLimit} icon={<Workflow size={13} />} /></td>
            <td><span className="pa-created"><Clock3 size={13} />{formatDate(company.createdAt)}</span></td>
            <td><button type="button" className="pa-edit-btn" aria-label={`Manage ${company.name}`} onClick={() => setDialogCompany(company)} data-testid={`button-manage-company-${company.slug}`}><Pencil size={14} /><span>Manage</span></button></td>
          </tr>)}</tbody>
        </table>
        <div className="pa-table-footer"><span><i className="pa-live-pip" />Showing <b>{filtered.length}</b> of <b>{companies.length}</b> companies</span><span><Shield size={13} /> Each company’s data lives in its own database</span></div>
      </div>}
    </section>
    <ActivityPanel />
    {notice && <div className="pa-toast" role="status"><span><Check size={15} /></span>{notice}</div>}
    {openCompany !== undefined && <CompanyDialog company={openCompany || undefined} onClose={() => setDialogCompany(undefined)} onSaved={saved} />}
  </>;
}

export default function PlatformConsole({ basePath = '' }: { basePath?: string }) {
  const session = useGetPlatformSession();
  return <section className="platform-admin">
    <style>{styles}</style>
    <header className="pa-topline">
      <div className="pa-brandline"><span className="pa-brand-icon"><Layers3 size={15} /></span><span>flowbuilder</span><i /><span>PLATFORM CONSOLE</span></div>
      <div className="pa-topline-actions">
        {session.data && <span className="pa-secure"><Shield size={13} />{session.data.email}<span className="pa-secure-dot" /></span>}
        <a className="pa-top-link" href={`${basePath}/dashboard`}>Company workspace</a>
        <button type="button" className="pa-top-link" onClick={() => window.dispatchEvent(new Event('flowbuilder:signout'))} data-testid="button-platform-signout"><LogOut size={13} /> Sign out</button>
      </div>
    </header>
    <div className="pa-content">
      {session.isLoading ? <div className="pa-skeleton-list" aria-label="Checking access"><div className="pa-skeleton-row"><i /><span /><span /></div></div>
        : session.isError ? <div className="pa-state pa-error-state" role="alert"><div className="pa-state-icon"><CircleAlert size={19} /></div><h3>Couldn’t check your access</h3><p>Try again in a moment.</p><button type="button" className="pa-secondary-btn" onClick={() => void session.refetch()}><RefreshCw size={15} /> Try again</button></div>
        : !session.data?.isPlatformAdmin ? <div className="pa-state"><div className="pa-state-icon"><Shield size={19} /></div><h3>Platform administrator access required</h3><p>This console is for FlowBuilder’s own administrators. Ask an administrator to mark your account as a platform administrator in Clerk.</p><a className="pa-secondary-btn" href={`${basePath}/dashboard`}>Go to your company workspace</a></div>
        : <CompaniesPage />}
    </div>
  </section>;
}

const styles = `
.platform-admin{--pa-ink:#26383c;--pa-muted:#81908b;--pa-line:#e6e6db;--pa-paper:#fffefa;--pa-green:#397e63;--pa-forest:#28483f;--pa-amber:#bd8450;min-height:0;background:#f6f5ed;color:var(--pa-ink);font-family:var(--app-font-sans,'DM Sans',sans-serif);padding-bottom:24px}
.platform-admin *{box-sizing:border-box}
.pa-topline{height:58px;display:flex;align-items:center;justify-content:space-between;padding:0 clamp(20px,5.1vw,76px);border-bottom:1px solid #e7e5db;background:#faf9f3}
.pa-brandline{display:flex;align-items:center;gap:9px;color:#304044;font-family:var(--app-font-serif,'Manrope',sans-serif);font-size:15px;font-weight:800;letter-spacing:-.04em}
.pa-brand-icon{display:grid;width:27px;height:27px;place-items:center;border-radius:8px;background:#e2eee4;color:#397e63}.pa-brandline i{height:15px;border-left:1px solid #d7d9ce;margin:0 5px}.pa-brandline{font-size:10px;letter-spacing:.1em;color:#82908a}.pa-brandline>span:nth-child(2){font-family:var(--app-font-serif,'Manrope',sans-serif);font-size:15px;letter-spacing:-.04em;color:#304044}
.pa-secure{display:flex;align-items:center;gap:7px;color:#77857e;font:500 9px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.09em}.pa-secure svg{color:#54856a}.pa-secure-dot{width:6px;height:6px;border-radius:50%;background:#6b9d78;margin-left:2px}
.pa-content{max-width:1390px;margin:0 auto;padding:45px clamp(20px,5.1vw,76px) 30px}
.pa-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:27px;animation:pa-rise .42s both}
.pa-eyebrow,.pa-section-kicker{display:flex;align-items:center;gap:8px;color:#78867e;font:500 9px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.12em}.pa-eyebrow>span{width:6px;height:6px;border-radius:50%;background:#57916f;box-shadow:0 0 0 3px #e3eee1}
.pa-heading h1{margin:11px 0 5px;color:#293a3e;font:800 clamp(31px,4vw,44px)/1.04 var(--app-font-serif,'Manrope',sans-serif);letter-spacing:-.055em}.pa-heading h1 span{color:#589174}.pa-heading p{margin:0;color:#84908a;font-size:12px;line-height:1.6}
.pa-primary-btn,.pa-secondary-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:8px;padding:10px 15px;font:700 11px var(--app-font-sans,'DM Sans',sans-serif);cursor:pointer;transition:transform .16s ease,background-color .16s ease,box-shadow .16s ease,border-color .16s ease}.pa-primary-btn{border:1px solid #397e63;background:#397e63;color:#fffefa;box-shadow:0 2px 5px #397e6326}.pa-primary-btn:hover{background:#2f6c54;box-shadow:0 5px 13px #397e632b;transform:translateY(-1px)}.pa-primary-btn:active,.pa-secondary-btn:active{transform:translateY(1px)}.pa-primary-btn:disabled,.pa-secondary-btn:disabled{opacity:.6;cursor:not-allowed;transform:none}.pa-create-btn{flex:none;padding:12px 17px}
.pa-overview{display:grid;grid-template-columns:1.1fr 1fr 1fr;gap:13px;margin-bottom:28px;animation:pa-rise .42s 60ms both}
.pa-overview-feature,.pa-overview-stat{position:relative;min-height:137px;overflow:hidden;border:1px solid #e6e4d9;border-radius:12px;padding:17px 19px;background:#fffefa;box-shadow:0 2px 8px #2c3d3a09}.pa-overview-feature{border-color:#28483f;background:#28483f;color:#f4f3e9}.pa-overview-label{display:flex;align-items:center;justify-content:space-between;color:#9da79e;font:500 8px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.1em}.pa-overview-label svg{color:#8a9a8f}.pa-overview-feature .pa-overview-label{color:#bdcbbf}.pa-overview-feature .pa-overview-label svg{color:#9bb9a1}
.pa-overview-value{margin-top:12px;font:800 35px/1 var(--app-font-serif,'Manrope',sans-serif);letter-spacing:-.06em;color:#34464a}.pa-overview-feature .pa-overview-value{color:#f5f2e7}.pa-overview-foot,.pa-stat-foot{margin-top:7px;color:#8a9590;font-size:10px}.pa-overview-feature .pa-overview-foot{color:#b9c9bc}.pa-stat-foot{display:flex;align-items:center;gap:6px}.pa-stat-dot{width:5px;height:5px;border-radius:50%}.pa-stat-dot.green{background:#67a67b}.pa-stat-dot.amber{background:#c68c56}.pa-overview-stamp{position:absolute;right:17px;bottom:17px;display:flex;align-items:center;gap:6px;color:#9dbba4;font:500 7px/1.45 var(--app-font-mono,'DM Mono',monospace);letter-spacing:.08em}.pa-overview-stamp svg{color:#78a888}.pa-value-skeleton{display:inline-block;width:42px;height:30px;border-radius:5px;background:#eaece4;animation:pa-shimmer 1.2s ease-in-out infinite alternate}.pa-overview-feature .pa-value-skeleton{background:#446257}
.pa-directory{overflow:hidden;border:1px solid #e5e3d9;border-radius:13px;background:#fffefa;box-shadow:0 3px 14px #2c3d3a08;animation:pa-rise .42s 110ms both}
.pa-directory-head{display:flex;align-items:flex-end;justify-content:space-between;gap:22px;border-bottom:1px solid #ecebe4;padding:19px 21px 17px}.pa-directory-head h2{margin:5px 0 4px;font:800 19px var(--app-font-serif,'Manrope',sans-serif);letter-spacing:-.04em;color:#344247}.pa-directory-head h2 span{margin-left:5px;color:#9ca59c;font:500 10px var(--app-font-mono,'DM Mono',monospace);letter-spacing:0}.pa-directory-head p{margin:0;color:#8a9590;font-size:10px}.pa-tools{display:flex;gap:8px;align-items:center}.pa-search,.pa-filter-label{height:34px;display:flex;align-items:center;gap:8px;border:1px solid #e4e3d9;border-radius:7px;background:#fffefa;color:#89948e;padding:0 10px}.pa-search{width:204px}.pa-search input{width:100%;border:0;outline:0;background:transparent;color:#3b4a4e;font:11px var(--app-font-sans,'DM Sans',sans-serif)}.pa-search input::placeholder{color:#a4aba4}.pa-filter-label{position:relative;min-width:105px}.pa-filter-label select{appearance:none;width:100%;border:0;outline:0;background:transparent;color:#697772;font:600 10px var(--app-font-sans,'DM Sans',sans-serif);cursor:pointer;padding-right:10px}.pa-filter-label>svg{position:absolute;right:9px;pointer-events:none}.pa-visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.pa-table-wrap{overflow-x:auto}.pa-table{width:100%;border-collapse:collapse;text-align:left;min-width:830px}.pa-table thead th{height:39px;background:#fbfaf6;color:#9aa29b;font:500 8px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.1em}.pa-table th{padding:0 15px}.pa-table th:first-child,.pa-table td:first-child{padding-left:21px}.pa-table th:last-child,.pa-table td:last-child{padding-right:19px;text-align:right}.pa-tenant-row{border-top:1px solid #efeee7;animation:pa-rise .34s both}.pa-tenant-row:hover td{background:#fcfbf7}.pa-tenant-row td{padding:15px;color:#59686a;font-size:10px;transition:background-color .15s ease}.pa-tenant-identity{display:flex;align-items:center;gap:10px;min-width:190px}.pa-monogram{position:relative;display:grid;width:35px;height:35px;flex:none;place-items:center;border:1px solid color-mix(in srgb,var(--tenant-color),white 76%);border-radius:9px;background:color-mix(in srgb,var(--tenant-color),white 91%);color:var(--tenant-color);font:800 14px var(--app-font-serif,'Manrope',sans-serif)}.pa-monogram img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;padding:4px;border-radius:8px;background:#fffefa}.pa-tenant-copy{display:flex;min-width:0;flex-direction:column;gap:4px}.pa-tenant-copy>b{overflow:hidden;max-width:190px;color:#3c4b4e;font-size:11px;text-overflow:ellipsis;white-space:nowrap}.pa-tenant-copy small{display:flex;align-items:center;gap:4px;color:#929b95;font-size:9px}.pa-tenant-copy small svg{color:#82988a}.pa-tenant-copy code{color:#88948e;font:9px var(--app-font-mono,'DM Mono',monospace)}
.pa-plan-tag{display:inline-flex;align-items:center;gap:6px;border-radius:5px;padding:5px 7px;background:#f2f1eb;color:#69736e;font-size:9px;font-weight:700;text-transform:capitalize;white-space:nowrap}.pa-plan-tag i{width:5px;height:5px;border-radius:50%;background:#929b91}.pa-plan-tag.plan-professional{background:#eaf1e9;color:#49775a}.pa-plan-tag.plan-professional i{background:#59916b}.pa-plan-tag.plan-enterprise{background:#f5eee1;color:#967243}.pa-plan-tag.plan-enterprise i{background:#b5894f}
.pa-usage{width:133px}.pa-usage-top{display:flex;align-items:center;justify-content:space-between;gap:7px}.pa-usage-label{display:flex;align-items:center;gap:5px;color:#87918b;font-size:9px}.pa-usage-label svg{color:#78907e}.pa-usage-numbers{color:#505f60;font:500 9px var(--app-font-mono,'DM Mono',monospace);white-space:nowrap}.pa-usage-numbers i{color:#b0b6af;font-style:normal}.pa-usage-numbers.is-over{color:#a6564a}.pa-track{height:4px;margin-top:7px;overflow:hidden;border-radius:9px;background:#efeee7}.pa-track>span{display:block;height:100%;border-radius:inherit;background:#78a681;transition:width .42s cubic-bezier(.2,.7,.2,1)}.pa-track>span.is-over{background:#bd7661}
.pa-created{display:flex;align-items:center;gap:6px;color:#77847e;white-space:nowrap}.pa-created svg{color:#9ba59e}.pa-edit-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid #e5e5dc;border-radius:6px;padding:7px 9px;background:#fffefa;color:#6f7d75;font:600 9px var(--app-font-sans,'DM Sans',sans-serif);cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease,transform .15s ease}.pa-edit-btn:hover{border-color:#cbdccd;background:#eff5ed;color:#397e63;transform:translateY(-1px)}
.pa-table-footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid #efeee7;padding:11px 20px;color:#8b9690;font-size:9px}.pa-table-footer>span{display:flex;align-items:center;gap:5px}.pa-table-footer b{color:#596963;font-weight:700}.pa-table-footer svg{color:#78917f}.pa-live-pip{width:5px;height:5px;border-radius:50%;background:#69a47a}
.pa-state{display:flex;min-height:265px;flex-direction:column;align-items:center;justify-content:center;padding:30px;text-align:center}.pa-state-icon{display:grid;width:42px;height:42px;place-items:center;border:1px solid #e1e8db;border-radius:12px;background:#f2f5ed;color:#598167}.pa-state h3{margin:13px 0 5px;color:#40504e;font:800 16px var(--app-font-serif,'Manrope',sans-serif);letter-spacing:-.03em}.pa-state p{max-width:340px;margin:0 0 16px;color:#87928c;font-size:10px;line-height:1.7}.pa-error-state .pa-state-icon{border-color:#efd8d1;background:#fbefec;color:#b66154}
.pa-secondary-btn{border:1px solid #e2e2d9;background:#fffefa;color:#65736d}.pa-secondary-btn:hover{border-color:#ccd9cd;background:#f5f7f0;color:#397e63}
.pa-skeleton-list{padding:3px 20px}.pa-skeleton-row{height:67px;display:flex;align-items:center;gap:20px;border-bottom:1px solid #efeee7}.pa-skeleton-row i,.pa-skeleton-row span{display:block;height:11px;border-radius:5px;background:linear-gradient(90deg,#eeeee6,#f7f6f0,#eeeee6);background-size:200% 100%;animation:pa-shimmer 1.3s infinite alternate}.pa-skeleton-row i{width:35px;height:35px;border-radius:9px}.pa-skeleton-row span{width:90px}.pa-skeleton-row span:first-of-type{width:180px}
.pa-footnote{display:flex;justify-content:space-between;gap:12px;padding:17px 2px 0;color:#929c94;font-size:9px}.pa-footnote span{display:flex;align-items:center;gap:6px}.pa-footnote svg{color:#73917b}.pa-footnote span:last-child{font:500 8px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.09em}.pa-footnote i{color:#bd8d5d;font-style:normal}
.pa-toast{position:fixed;right:24px;bottom:22px;z-index:120;display:flex;align-items:center;gap:9px;border:1px solid #d8e5d9;border-radius:10px;padding:12px 15px;background:#fffefa;color:#52675a;box-shadow:0 12px 36px #253c3020;font-size:11px;animation:pa-rise .22s both}.pa-toast>span{display:grid;width:23px;height:23px;place-items:center;border-radius:7px;background:#e8f2e8;color:#43805a}
.pa-backdrop{position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:18px;background:#1f343647;backdrop-filter:blur(3px);animation:pa-fade .18s both}.pa-dialog{width:min(590px,100%);max-height:calc(100dvh - 36px);overflow:auto;border:1px solid #e6e4d9;border-radius:15px;background:#fffefa;box-shadow:0 22px 70px #1c282b38;animation:pa-rise .22s cubic-bezier(.2,.7,.2,1) both}.pa-dialog-head{display:flex;align-items:flex-start;gap:12px;border-bottom:1px solid #eceae2;padding:19px 22px}.pa-dialog-mark{display:grid;width:34px;height:34px;flex:none;place-items:center;border-radius:9px;background:#e9f1e7;color:#4a8060}.pa-dialog-title-wrap{flex:1}.pa-kicker{color:#849188;font:500 8px var(--app-font-mono,'DM Mono',monospace);letter-spacing:.12em}.pa-dialog-head h2{margin:4px 0 3px;color:#304145;font:800 20px var(--app-font-serif,'Manrope',sans-serif);letter-spacing:-.04em}.pa-dialog-head p{margin:0;color:#89948e;font-size:10px}.pa-icon-btn{display:grid;width:30px;height:30px;flex:none;place-items:center;border:0;border-radius:7px;background:transparent;color:#87918d;cursor:pointer}.pa-icon-btn:hover{background:#f2f1eb;color:#3d4d4c}
.pa-dialog-body{padding:17px 22px 18px}.pa-form-section{padding:0 0 16px;margin-bottom:16px;border-bottom:1px solid #eeede6}.pa-last-section{padding-bottom:0;margin-bottom:0;border-bottom:0}.pa-form-section-head{display:flex;align-items:center;gap:9px;margin-bottom:13px}.pa-section-index{color:#7b9b80;font:500 9px var(--app-font-mono,'DM Mono',monospace)}.pa-form-section-head div{display:flex;flex-direction:column;gap:2px}.pa-form-section-head b{color:#4a5959;font-size:10px}.pa-form-section-head small{color:#929b94;font-size:9px}
.pa-field{display:block;margin-top:11px}.pa-field>span{display:block;margin-bottom:6px;color:#53615e;font-size:10px;font-weight:700}.pa-field input,.pa-select-wrap select{display:block;width:100%;height:36px;min-width:0;border:1px solid #e2e1d8;border-radius:7px;padding:0 10px;background:#fffefa;color:#36464a;font:11px var(--app-font-sans,'DM Sans',sans-serif);transition:border-color .16s ease,box-shadow .16s ease}.pa-field input:focus,.pa-select-wrap select:focus{border-color:#75a487;box-shadow:0 0 0 3px #397e6318;outline:0}.pa-field input::placeholder{color:#abb1a9}.pa-field input[aria-invalid=true]{border-color:#c77c6c}.pa-field small{display:block;margin-top:5px;color:#929a94;font-size:8px;line-height:1.5}.pa-field .pa-field-error{color:#a74e43;font-size:9px}.pa-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}.pa-select-wrap{position:relative}.pa-select-wrap select{appearance:none;padding-right:28px;cursor:pointer}.pa-select-wrap svg{position:absolute;right:10px;top:11px;color:#89958e;pointer-events:none}.pa-brand-grid{grid-template-columns:.65fr 1.35fr}.pa-server-error{display:flex;align-items:flex-start;gap:9px;margin-top:13px;border:1px solid #efd3ce;border-radius:8px;padding:10px 11px;background:#fbefed;color:#a24d43;font-size:10px;line-height:1.55}.pa-server-error svg{flex:none;margin-top:1px}.pa-dialog-actions{display:flex;justify-content:flex-end;gap:8px;border-top:1px solid #eceae2;padding:13px 22px 16px}.pa-spin{animation:pa-spin .85s linear infinite}
.platform-admin{min-height:100dvh}
.pa-topline-actions{display:flex;align-items:center;gap:14px}.pa-top-link{display:inline-flex;align-items:center;gap:6px;border:1px solid #e2e2d9;border-radius:7px;padding:6px 10px;background:#fffefa;color:#5f6e68;font:600 10px var(--app-font-sans,'DM Sans',sans-serif);text-decoration:none;cursor:pointer}.pa-top-link:hover{border-color:#ccd9cd;color:#397e63}
.pa-status-tag{display:inline-flex;align-items:center;gap:6px;border-radius:5px;padding:5px 7px;background:#f2f1eb;color:#69736e;font-size:9px;font-weight:700;white-space:nowrap}.pa-status-tag i{width:5px;height:5px;border-radius:50%;background:currentColor}.pa-status-tag.status-active{background:#eaf1e9;color:#49775a}.pa-status-tag.status-provisioning{background:#eef1f5;color:#4d6680}.pa-status-tag.status-suspended{background:#f5eee1;color:#967243}.pa-status-tag.status-failed{background:#fbefec;color:#a74e43}
.pa-row-warning{display:block;margin-top:5px;color:#a7684a;font-size:8px}.pa-db-name{display:inline-flex;align-items:center;gap:5px;color:#78907e}.pa-db-name code{color:#59686a;font:9px var(--app-font-mono,'DM Mono',monospace)}
.pa-db-card{margin-bottom:16px;border:1px solid #e6e4d9;border-radius:10px;padding:13px;background:#fbfaf6}.pa-db-card-row{display:flex;align-items:center;gap:10px}.pa-db-card-row>div{flex:1;display:flex;flex-direction:column;gap:3px}.pa-db-card-row b{color:#3c4b4e;font:600 11px var(--app-font-mono,'DM Mono',monospace)}.pa-db-card-row small{color:#8a9590;font-size:9px}.pa-db-card-row code{font:9px var(--app-font-mono,'DM Mono',monospace)}.pa-db-icon{display:grid;width:30px;height:30px;place-items:center;border-radius:8px;background:#e9f1e7;color:#4a8060}
.pa-db-actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:11px}.pa-db-actions .pa-secondary-btn{padding:7px 10px;font-size:10px}.pa-danger-btn{color:#a74e43}.pa-danger-btn:hover{border-color:#efd3ce;background:#fbefed;color:#a24d43}.pa-db-admin{display:block;margin-top:10px;color:#8a9590;font-size:9px}.pa-field small code{font:8px var(--app-font-mono,'DM Mono',monospace);color:#4a5959}
.pa-activity{margin-top:18px}.pa-activity-list{list-style:none;margin:0;padding:6px 21px 12px}.pa-activity-list li{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid #efeee7;color:#4a5959;font-size:10px}.pa-activity-list li:last-child{border-bottom:0}.pa-activity-list small{display:block;margin-top:3px;color:#8a9590;font-size:9px}.pa-activity-dot{display:grid;width:24px;height:24px;flex:none;place-items:center;border-radius:7px;background:#f2f5ed;color:#598167}.pa-activity-empty{padding:22px;color:#8a9590;font-size:10px;text-align:center}
@media(max-width:600px){.pa-topline-actions .pa-secure{display:none}.pa-topline-actions{gap:8px}}
@keyframes pa-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}@keyframes pa-fade{from{opacity:0}to{opacity:1}}@keyframes pa-shimmer{from{opacity:.55}to{opacity:1}}@keyframes pa-spin{to{transform:rotate(360deg)}}
@media(max-width:850px){.pa-content{padding-top:32px}.pa-overview{grid-template-columns:1fr 1fr}.pa-overview-feature{grid-row:span 2}.pa-directory-head{align-items:flex-start;flex-direction:column}.pa-tools{width:100%}.pa-search{flex:1}.pa-table-footer>span:last-child{display:none}}
@media(max-width:600px){.pa-topline{height:52px;padding:0 18px}.pa-secure{font-size:0}.pa-secure svg{width:16px;height:16px}.pa-content{padding:28px 15px 22px}.pa-heading{align-items:flex-start;flex-direction:column;gap:16px;margin-bottom:20px}.pa-heading h1{font-size:34px}.pa-create-btn{width:100%}.pa-overview{gap:8px;margin-bottom:19px}.pa-overview-feature,.pa-overview-stat{min-height:114px;padding:13px}.pa-overview-feature{grid-row:span 1;grid-column:span 2}.pa-overview-value{font-size:29px}.pa-overview-stamp{right:13px;bottom:13px}.pa-directory-head{padding:16px 14px}.pa-directory-head h2{font-size:17px}.pa-tools{gap:6px}.pa-search{width:auto;min-width:0}.pa-search input{font-size:10px}.pa-filter-label{min-width:90px;padding:0 8px}.pa-table{min-width:790px}.pa-table-footer{padding:10px 13px}.pa-footnote{flex-direction:column}.pa-dialog-head{padding:16px}.pa-dialog-body{padding:14px 16px}.pa-dialog-actions{padding:12px 16px 14px}.pa-dialog-actions button{flex:1}.pa-form-grid,.pa-brand-grid{grid-template-columns:1fr;gap:0}.pa-state{min-height:235px;padding:22px}.pa-toast{right:12px;bottom:12px;left:12px;justify-content:center}.pa-directory{border-radius:11px}}
@media(prefers-reduced-motion:reduce){.platform-admin *,.platform-admin *::before,.platform-admin *::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
`;
