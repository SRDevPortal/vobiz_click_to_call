frappe.pages['vobiz-agent-console'].on_page_load = function(wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: '',
		single_column: true
	});
	$(wrapper).find('.page-head').hide();
	$(wrapper).find('.page-body').css('padding-top', '12px');
	wrapper.vobiz_agent_console = new VobizAgentConsole(page);
};

frappe.pages['vobiz-agent-console'].on_page_show = function(wrapper) {
	if (wrapper.vobiz_agent_console) {
		wrapper.vobiz_agent_console.on_page_show();
	}
};

frappe.pages['vobiz-agent-console'].on_page_hide = function(wrapper) {
	if (wrapper.vobiz_agent_console) {
		wrapper.vobiz_agent_console.on_page_hide();
	}
};

const VOBIZ_WHATSAPP_PAGE_SIZE = 30;
const VOBIZ_AGENT_IDLE_MS = 5 * 60 * 1000;
const VOBIZ_MISSED_CALL_SEEN_KEY = 'vobiz_agent_console_missed_call_seen';

class VobizAgentConsole {
	constructor(page) {
		this.page = page;
		this.state = {
			queue: [],
			console_view: 'queue',
			encounter_page: 1,
			encounters: [],
			encounter_columns: [],
			queue_meta: this.default_queue_meta(),
			selected: null,
			selected_queue_keys: new Set(),
			active_call: null,
			ending_active_call: false,
			call_started_at: null,
			dispositions: [],
			patient_followup_status_options: [],
			lead_disposition_context: {},
			ai_disposition_enabled: false,
			restore_checked: false,
			restore_in_flight: false,
			active_workdesk_key: null,
			active_workdesk_body: null,
			active_workdesk_row: null,
			active_workdesk_dialog: null,
			detail_loading_key: null,
			workdesk_live_call: null,
			workdesk_live_call_log: null,
			workdesk_live_polling: false,
			disposition_prompted_call_log: null,
			active_disposition_call_log: null,
			navigating_from_workdesk: false,
			last_callback_call_log: null,
			queue_filters: [],
			queue_source_filter: this.load_saved_queue_source(),
			queue_sort_by: 'creation_desc',
			queue_page: 1,
			queue_page_size: 25,
			queue_has_more: false,
			missed_call_seen: this.load_missed_call_seen(),
			filter_group: null,
			auto_dial: {
				running: false,
				in_flight: false,
				queue: [],
				cursor: 0,
				results: [],
				events: [],
				current: null,
				awaiting_disposition: false,
				started_at: null,
				stopped_at: null
			}
		};
		this.timer = null;
		this.poller = null;
		this.load_in_flight = false;
		this.search_timer = null;
		this.heartbeat_timer = null;
		this.heartbeat_in_flight = false;
		this.last_heartbeat_at = 0;
		this.idle_timer = null;
		this.is_idle_offline = false;
		this.attendance_tab_id = this.get_attendance_tab_id();
		this.render();
		this.bind();
        this.load_encounter_views();
		this.bind_realtime();
		this.start_console_heartbeat();
		this.load();
		this.start_polling();
	}

	default_queue_meta() {
		return {
			source: 'CRM Lead',
			doctype: 'CRM Lead',
			title: __('Lead Queue'),
			id_label: __('CRM Lead ID'),
			selected_label: __('leads'),
			summary_tab_label: __('CRM Lead'),
			data_label: __('CRM Lead Data'),
			empty_message: __('No callable records found')
		};
	}

	render() {
		this.page.main.html(`
			<div class="vobiz-console">
				<div class="vobiz-console-head">
					<div>
						<div class="vobiz-eyebrow">${__('APP / VOBIZ CALL CENTER / DIALER')}</div>
						<h2>${__('Vobiz Agent Call Center')}</h2>
					</div>
					<div class="vobiz-head-actions">
						<div class="vobiz-head-active-call hidden" data-role="head-active-call">
							<span class="vobiz-head-call-pulse"></span>
							<div class="vobiz-head-call-copy">
								<small data-role="head-call-status">${__('Active Call')}</small>
								<strong data-role="head-call-customer"></strong>
							</div>
							<button type="button" class="btn btn-danger btn-xs" data-action="end-active-call">
								<i class="fa fa-phone"></i> ${__('End Call')}
							</button>
						</div>
						<button class="btn btn-default btn-sm" data-action="open-analytics">
							<i class="fa fa-line-chart"></i> ${__('Analytics')}
						</button>
						<div class="vobiz-agent-state">
							<span class="vobiz-state-dot"></span>
							<span data-role="availability">${__('Checking')}</span>
					</div>
					</div>
				</div>

                <div class="vobiz-tabs">
                    <button class="hidden" data-console-view="queue">${__('Lead / Patient Queue')}</button>
                    <button class="hidden" data-console-view="encounters">${__('Patient Encounter List')}</button>
                    <button class="hidden" data-console-view="ndr">${__('NDR')}</button>
                </div>
                <section class="vobiz-band hidden" data-role="no-queues"></section>
                <section class="vobiz-band hidden" data-role="encounter-panel">
                    <div class="vobiz-section-title">
                        <h3 data-role="encounter-title">${__('Patient Encounter List')}</h3>
                        <div class="vobiz-queue-tools">
                            <div class="frappe-control form-group control-input-wrapper hidden" data-fieldtype="Select" data-role="ndr-sort-wrapper"><div class="control-input flex align-center">
                                <select class="form-control input-sm" data-role="ndr-sort" aria-label="${__('Sort queue')}" title="${__('Sort queue')}">
                                    <option value="modified_desc">${__('Recently Updated')}</option>
                                    <option value="modified_asc">${__('Oldest Updated')}</option>
                                    <option value="creation_desc">${__('Newest Created')}</option>
                                    <option value="creation_asc">${__('Oldest Created')}</option>
                                    <option value="patient_name_asc">${__('Name A-Z')}</option>
                                    <option value="patient_name_desc">${__('Name Z-A')}</option>
                                    <option value="encounter_date_desc">${__('Newest Encounter')}</option>
                                    <option value="encounter_date_asc">${__('Oldest Encounter')}</option>
                                </select><div class="select-icon">${frappe.utils.icon('select', 'sm')}</div>
                            </div></div>
                            <div class="filter-selector hidden" data-role="ndr-filter-selector"><div class="btn-group">
                                <button class="btn btn-default btn-sm filter-button" data-action="ndr-filters">
                                    <span class="filter-icon">${frappe.utils.icon('es-line-filter')}</span>
                                    <span class="button-label">${__('Filter')}</span>
                                </button>
                                <button class="btn btn-default btn-sm filter-x-button" data-action="clear-ndr-filters" title="${__('Clear all filters')}" aria-label="${__('Clear all filters')}">
                                    <span class="filter-icon">${frappe.utils.icon('es-small-close')}</span>
                                </button>
                            </div></div>
                            <input class="form-control input-sm" data-role="encounter-search" placeholder="${__('Search encounter or patient')}">
                            <button class="btn btn-default btn-sm" data-action="refresh-encounters">${__('Refresh')}</button>
                            ${frappe.user.has_role('System Manager') ? '<button class="btn btn-default btn-sm" data-action="encounter-settings">' + __('Settings') + '</button>' : ''}
                        </div>
                    </div>
                    <div class="vobiz-table-wrap">
                        <table class="table table-sm vobiz-table" data-role="encounter-table">
                            <thead></thead><tbody></tbody>
                        </table>
                    </div>
                    <div class="vobiz-pagination">
                        <span data-role="encounter-page-label"></span>
                        <div class="vobiz-page-controls">
                            <button class="btn btn-default btn-sm" data-action="encounter-prev">${__('Previous')}</button>
                            <button class="btn btn-default btn-sm" data-action="encounter-next">${__('Next')}</button>
                        </div>
                    </div>
                </section>
				<section class="vobiz-band vobiz-dialer-control hidden">
					<div>
						<strong>${__('Auto-Dial Controls')}</strong>
						<div class="text-muted" data-role="selected-count">${__('0 leads selected')}</div>
					</div>
					<div class="vobiz-actions">
						<button class="btn btn-default btn-sm" data-action="refresh">
							<i class="fa fa-refresh"></i> ${__('Refresh')}
						</button>
						<button class="btn btn-primary btn-sm" data-action="toggle-auto" data-role="auto-toggle">
							<i class="fa fa-play"></i> ${__('Start Auto Dial')}
						</button>
						<button class="btn btn-default btn-sm" data-action="auto-report">
							<i class="fa fa-list"></i> ${__('Auto Dial Report')}
						</button>
					</div>
				</section>

				<div class="vobiz-layout hidden">
					<section class="vobiz-band vobiz-queue">
						<div class="vobiz-section-title">
							<h3 data-role="queue-title">${__('Lead Queue')}</h3>
							<div class="vobiz-queue-tools">
								<select class="form-control input-sm hidden" data-role="queue-source-filter"></select>
								<select class="form-control input-sm" data-role="queue-sort">
									<option value="modified_desc">${__('Recently Updated')}</option>
									<option value="modified_asc">${__('Oldest Updated')}</option>
									<option value="creation_desc" selected>${__('Newest Created')}</option>
									<option value="creation_asc">${__('Oldest Created')}</option>
									<option value="name_asc">${__('Name A-Z')}</option>
									<option value="name_desc">${__('Name Z-A')}</option>
									<option value="whatsapp_unread_desc">${__('New WhatsApp Msgs')}</option>
									<option value="next_follow_up_asc">${__('Next Follow-up')}</option>
								</select>
								<button class="btn btn-default btn-sm vobiz-filter-btn" data-action="open-filters">
									<i class="fa fa-filter filter-icon"></i> <span class="button-label">${__('Filters')}</span>
								</button>
								<input class="form-control input-sm" data-role="search" placeholder="${__('Search')}">
							</div>
						</div>
						<div class="vobiz-table-wrap">
							<table class="table table-sm vobiz-table">
								<thead>
									<tr>
										<th style="width: 34px"><input type="checkbox" data-role="check-all"></th>
										<th style="width: 170px" data-role="queue-id-label">${__('CRM Lead ID')}</th>
										<th>${__('Name')}</th>
										<th>${__('Phone')}</th>
										<th style="width: 112px">${__('Missed Call')}</th>
										<th style="width: 92px">${__('WhatsApp')}</th>
										<th class="vobiz-patient-col hidden">${__('Department')}</th>
										<th class="vobiz-patient-col hidden">${__('Disease')}</th>
										<th class="vobiz-patient-col hidden">${__('Language')}</th>
										<th class="vobiz-patient-col hidden">${__('Follow-up ID')}</th>
										<th class="vobiz-patient-col hidden">${__('Day')}</th>
										<th class="vobiz-team-col">${__('Team')}</th>
										<th class="vobiz-lead-owner-col">${__('Lead Owner')}</th>
										<th style="width: 150px">${__('Status')}</th>
										<th style="width: 150px">${__('Next Action')}</th>
										<th style="width: 86px">${__('Updated On')}</th>
										<th style="width: 180px">${__('Created On')}</th>
										<th style="width: 88px">${__('Action')}</th>
									</tr>
								</thead>
								<tbody data-role="queue"></tbody>
							</table>
						</div>
						<div class="vobiz-pagination" data-role="queue-pagination">
							<div class="vobiz-page-summary" data-role="queue-page-summary"></div>
							<div class="vobiz-page-controls">
								<select class="form-control input-sm" data-role="queue-page-size">
									<option value="10">10</option>
									<option value="25" selected>25</option>
									<option value="50">50</option>
									<option value="100">100</option>
								</select>
								<button class="btn btn-default btn-sm" data-action="queue-page-prev"><i class="fa fa-chevron-left"></i></button>
								<span class="vobiz-page-number" data-role="queue-page-number"></span>
								<button class="btn btn-default btn-sm" data-action="queue-page-next"><i class="fa fa-chevron-right"></i></button>
							</div>
						</div>
					</section>

					</div>
				</div>
			`);
		this.inject_styles();
	}

	inject_styles() {
		if ($('#vobiz-agent-console-style').length) return;
		$('head').append(`
			<style id="vobiz-agent-console-style">
				.vobiz-console { background: #f7f7fb; margin: 0 -15px -15px; min-height: calc(100vh - 72px); overflow-x: hidden; padding: 24px; }
				.vobiz-console-head { align-items: center; display: flex; justify-content: space-between; margin-bottom: 20px; }
				.vobiz-console-head h2 { font-size: 22px; font-weight: 700; margin: 0; }
				.vobiz-eyebrow { color: #6b7280; font-size: 11px; font-weight: 700; letter-spacing: .04em; margin-bottom: 4px; }
				.vobiz-head-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; }
				.vobiz-head-active-call { align-items: center; background: #fff7ed; border: 1px solid #fdba74; border-radius: 7px; display: flex; gap: 9px; max-width: 420px; padding: 5px 7px 5px 10px; }
				.vobiz-head-active-call.hidden { display: none; }
				.vobiz-head-call-pulse { animation: vobiz-call-pulse 1.4s infinite; background: #16a34a; border-radius: 50%; flex: 0 0 auto; height: 9px; width: 9px; }
				.vobiz-head-call-copy { display: flex; flex-direction: column; line-height: 1.15; min-width: 0; }
				.vobiz-head-call-copy small { color: #9a3412; font-size: 10px; font-weight: 800; text-transform: uppercase; }
				.vobiz-head-call-copy strong { color: #431407; max-width: 230px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
				@keyframes vobiz-call-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(22, 163, 74, .35); } 50% { box-shadow: 0 0 0 5px rgba(22, 163, 74, 0); } }
				.vobiz-agent-state { align-items: center; background: #fff; border: 1px solid #e5e7eb; border-radius: 6px; display: flex; gap: 8px; padding: 8px 12px; }
				.vobiz-state-dot { background: #16a34a; border-radius: 50%; height: 9px; width: 9px; }
				.vobiz-stats { display: grid; gap: 16px; grid-template-columns: repeat(6, minmax(0, 1fr)); margin-bottom: 16px; }
				.vobiz-stat { background: #fff; border: 1px solid #ebeef2; border-radius: 8px; padding: 18px; }
				.vobiz-stat.clickable { cursor: pointer; transition: border-color .15s ease, transform .15s ease; }
				.vobiz-stat.clickable:hover { border-color: #b8d8ff; transform: translateY(-1px); }
				.vobiz-stat strong { display: block; font-size: 28px; line-height: 1.1; margin-top: 10px; }
				.vobiz-stat span { color: #4b5563; font-size: 12px; font-weight: 700; }
				.vobiz-stat small { color: #6b7280; display: block; font-size: 11px; margin-top: 7px; min-height: 15px; }
				.vobiz-stat.danger { border-top: 4px solid #dc2626; }
				.vobiz-stat.success { border-top: 4px solid #16a34a; }
				.vobiz-stat.warning { border-top: 4px solid #ca8a04; }
				.vobiz-stat.info { border-top: 4px solid #0284c7; }
				.vobiz-stat.neutral { border-top: 4px solid #64748b; }
				.vobiz-performance-head { align-items: center; display: flex; justify-content: space-between; margin-bottom: 14px; }
				.vobiz-performance-head h4 { font-size: 18px; font-weight: 800; margin: 2px 0 0; }
				.vobiz-perf-kpis { display: grid; gap: 12px; grid-template-columns: repeat(4, minmax(0, 1fr)); margin-bottom: 18px; }
				.vobiz-perf-kpi { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 8px; padding: 12px; }
				.vobiz-perf-kpi span { color: #6b7280; display: block; font-size: 11px; font-weight: 800; margin-bottom: 6px; text-transform: uppercase; }
				.vobiz-perf-kpi strong { font-size: 24px; line-height: 1; }
				.vobiz-performance-section { border-top: 1px solid #eef0f3; margin-top: 14px; padding-top: 14px; }
				.vobiz-performance-section h4 { font-size: 15px; font-weight: 800; margin: 0 0 10px; }
				.vobiz-performance-table { table-layout: auto; }
				.vobiz-performance-table th { color: #6b7280; font-size: 11px; font-weight: 800; }
				.vobiz-performance-table td { vertical-align: middle; white-space: normal; word-break: break-word; }
				.vobiz-performance-table code { white-space: nowrap; }
				.vobiz-icon { align-items: center; border: 1px solid currentColor; border-radius: 6px; display: inline-flex; height: 30px; justify-content: center; width: 30px; }
				.vobiz-band { background: #fff; border: 1px solid #ebeef2; border-radius: 8px; margin-bottom: 16px; padding: 16px; }
				.vobiz-dialer-control { align-items: center; display: flex; justify-content: space-between; }
				.vobiz-actions { display: flex; gap: 10px; }
					.vobiz-layout { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
				.vobiz-section-title { align-items: center; display: flex; gap: 12px; justify-content: space-between; margin-bottom: 12px; }
				.vobiz-section-title h3 { font-size: 15px; font-weight: 700; margin: 0; }
				.vobiz-queue-tools { display: flex; gap: 8px; justify-content: flex-end; min-width: 280px; }
				.vobiz-filter-btn { align-items: center !important; display: inline-flex !important; flex: 0 0 auto; gap: 6px; justify-content: center; min-width: 86px; white-space: nowrap !important; width: auto !important; }
				.vobiz-filter-btn .filter-icon, .vobiz-filter-btn .button-label { display: inline-block; line-height: 1; white-space: nowrap; }
				.vobiz-queue-tools select { max-width: 150px; }
				.vobiz-queue-tools input { max-width: 260px; }
				.vobiz-table-wrap { overflow-x: auto; }
				.vobiz-table { margin: 0; table-layout: fixed; }
				.vobiz-table th { color: #6b7280; font-size: 11px; font-weight: 700; }
				.vobiz-table td { overflow: hidden; text-overflow: ellipsis; vertical-align: middle; white-space: nowrap; }
				.vobiz-table .hidden { display: none; }
				.vobiz-pagination { align-items: center; border-top: 1px solid #eef0f3; display: flex; gap: 12px; justify-content: space-between; margin-top: 12px; padding-top: 12px; }
				.vobiz-page-summary { color: #6b7280; font-size: 12px; }
				.vobiz-page-controls { align-items: center; display: flex; gap: 8px; }
				.vobiz-page-controls select { width: 78px; }
				.vobiz-page-number { color: #374151; font-size: 12px; font-weight: 700; min-width: 86px; text-align: center; }
				.vobiz-person { align-items: center; display: flex; gap: 9px; min-width: 0; }
				.vobiz-avatar { align-items: center; background: #eaf3ff; border-radius: 50%; color: #2563eb; display: inline-flex; flex: 0 0 auto; font-weight: 700; height: 28px; justify-content: center; width: 28px; }
				.vobiz-status { font-size: 12px; font-weight: 700; }
				.vobiz-status.New { color: #0284c7; } .vobiz-status.Qualified, .vobiz-status.Converted { color: #16a34a; }
				.vobiz-status.Not { color: #dc2626; } .vobiz-status.Contacted { color: #ca8a04; }
				.vobiz-missed-cell { align-items: center; display: inline-flex; height: 28px; justify-content: center; min-width: 32px; position: relative; }
				.vobiz-missed-cell.clickable { cursor: pointer; }
				.vobiz-missed-count { align-items: center; background: #f3f4f6; border: 1px solid #eef0f3; border-radius: 6px; color: #111827; display: inline-flex; font-size: 12px; font-weight: 900; height: 28px; justify-content: center; min-width: 32px; padding: 0 7px; }
				button.vobiz-missed-cell { background: transparent; border: 0; padding: 0; }
				button.vobiz-missed-cell:focus .vobiz-missed-count, button.vobiz-missed-cell:hover .vobiz-missed-count { background: #fee2e2; border-color: #fecaca; color: #991b1b; }
				.vobiz-missed-badge { align-items: center; background: #ef4444; border: 2px solid #fff; border-radius: 999px; color: #fff; display: inline-flex; font-size: 9px; height: 18px; justify-content: center; line-height: 1; min-width: 18px; position: absolute; right: -6px; top: -7px; }
				.vobiz-missed-badge .fa { transform: rotate(135deg); }
				.vobiz-missed-cell.has-new .vobiz-missed-badge { animation: vobiz-missed-pulse 1.2s ease-in-out infinite; box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.45); }
				.vobiz-missed-empty { opacity: 0.75; }
				@keyframes vobiz-missed-pulse { 0% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.45); } 70% { box-shadow: 0 0 0 7px rgba(220, 38, 38, 0); } 100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0); } }
				.vobiz-missed-list { display: grid; gap: 10px; max-height: 520px; overflow: auto; }
				.vobiz-missed-row { border: 1px solid #eef0f3; border-radius: 8px; display: grid; gap: 8px; padding: 10px; }
				.vobiz-missed-row-head { align-items: center; display: flex; gap: 10px; justify-content: space-between; }
				.vobiz-missed-row-head strong { font-size: 13px; }
				.vobiz-missed-row-grid { display: grid; gap: 8px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
				.vobiz-missed-row-grid span { color: #6b7280; display: block; font-size: 11px; font-weight: 800; margin-bottom: 2px; }
				.vobiz-missed-row-grid div { min-width: 0; overflow-wrap: anywhere; }
				.vobiz-wa-queue { align-items: center; border-radius: 999px; display: inline-flex; font-size: 12px; font-weight: 800; gap: 5px; justify-content: center; min-height: 26px; min-width: 52px; padding: 3px 9px; }
				.vobiz-wa-queue.has-new { background: #dcfce7; border-color: #86efac; color: #15803d; }
				.vobiz-wa-queue.is-quiet { color: #dc2626; }
				.vobiz-wa-count { background: #16a34a; border-radius: 999px; color: #fff; font-size: 10px; line-height: 1; min-width: 17px; padding: 3px 5px; text-align: center; }
				.vobiz-wa-empty { color: #9ca3af; font-weight: 700; }
				.vobiz-side { min-width: 0; }
				.vobiz-pill { background: #eff6ff; border-radius: 999px; color: #2563eb; font-size: 12px; padding: 3px 8px; }
				.vobiz-call-focus { border-top: 1px solid #eef0f3; padding-top: 12px; }
				.vobiz-call-title { font-size: 16px; font-weight: 700; }
				.vobiz-call-timer { font-size: 36px; font-weight: 800; margin: 12px 0; }
				.vobiz-call-controls { display: flex; gap: 8px; }
				.vobiz-call-assets { border-top: 1px solid #eef0f3; font-size: 12px; margin-top: 12px; padding-top: 10px; }
				.vobiz-call-assets a { font-weight: 700; }
				.vobiz-auto-call-dialog .modal-dialog { max-width: min(520px, calc(100vw - 32px)); }
				.vobiz-auto-call-dialog .modal-body { padding: 16px; }
				.vobiz-auto-call-dialog .vobiz-band { margin-bottom: 0; }
				.vobiz-auto-live { border-top: 1px solid #eef0f3; display: grid; gap: 8px; max-height: 220px; overflow: auto; padding-top: 10px; }
				.vobiz-auto-event { border-left: 3px solid #d1d5db; padding-left: 8px; }
				.vobiz-auto-event.active { border-color: #0ea5e9; }
				.vobiz-auto-event.done { border-color: #16a34a; }
				.vobiz-auto-event.failed { border-color: #dc2626; }
				.vobiz-auto-event strong { display: block; font-size: 12px; }
				.vobiz-auto-event span { color: #6b7280; display: block; font-size: 11px; overflow-wrap: anywhere; }
				.vobiz-live-call { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; margin-bottom: 12px; padding: 12px; }
				.vobiz-live-call-head { align-items: center; display: flex; justify-content: space-between; margin-bottom: 10px; }
				.vobiz-live-call-head strong { font-size: 13px; }
				.vobiz-live-pill { background: #eef2ff; border-radius: 999px; color: #3730a3; font-size: 11px; font-weight: 800; padding: 3px 8px; }
				.vobiz-live-steps { display: grid; gap: 8px; }
				.vobiz-live-step { align-items: start; display: grid; gap: 9px; grid-template-columns: 22px minmax(0, 1fr); }
				.vobiz-live-dot { background: #d1d5db; border-radius: 50%; height: 10px; margin: 5px auto 0; width: 10px; }
				.vobiz-live-step.active .vobiz-live-dot { background: #0ea5e9; box-shadow: 0 0 0 4px rgba(14, 165, 233, .12); }
				.vobiz-live-step.done .vobiz-live-dot { background: #16a34a; }
				.vobiz-live-step.failed .vobiz-live-dot { background: #dc2626; }
				.vobiz-live-title { font-size: 12px; font-weight: 800; }
				.vobiz-live-meta { color: #6b7280; font-size: 12px; overflow-wrap: anywhere; }
				.vobiz-transcript { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 6px; margin-top: 6px; max-height: 120px; overflow: auto; padding: 8px; white-space: pre-wrap; }
				.vobiz-side textarea, .vobiz-side select { margin-bottom: 10px; }
				.vobiz-tabs { border-bottom: 1px solid #e5e7eb; display: flex; flex-wrap: wrap; gap: 20px; margin: -4px 0 16px; max-width: 100%; }
				.vobiz-tabs button { background: none; border: 0; border-bottom: 2px solid transparent; font-weight: 700; padding: 8px 0; }
				.vobiz-tabs button.active { border-color: #111827; }
				.vobiz-context-grid { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr) 360px; min-height: 210px; }
				.vobiz-guidance-list { margin: 0; padding-left: 18px; }
				.vobiz-history-row { border-bottom: 1px solid #eef0f3; display: grid; gap: 8px; grid-template-columns: 130px 100px 1fr; padding: 8px 0; }
				.vobiz-info-list { display: grid; gap: 14px; margin-top: 12px; }
				.vobiz-info-row { align-items: center; display: grid; gap: 12px; grid-template-columns: 38px minmax(0, 1fr); }
				.vobiz-info-icon { align-items: center; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 50%; display: flex; height: 38px; justify-content: center; width: 38px; }
				.vobiz-detail-head { align-items: center; display: flex; gap: 12px; justify-content: space-between; margin-bottom: 14px; }
				.vobiz-detail-head h3 { font-size: 16px; font-weight: 700; margin: 0; }
				.vobiz-audio-list { display: grid; gap: 12px; }
				.vobiz-audio-card { border: 1px solid #eef0f3; border-radius: 8px; padding: 12px; }
				.modal-dialog.modal-xl, .modal-dialog.modal-extra-large { max-width: min(1200px, calc(100vw - 32px)); }
				.vobiz-workdesk-modal { overflow-x: hidden; }
				.vobiz-workdesk-modal .modal-dialog { margin-left: auto; margin-right: auto; max-width: min(1180px, calc(100vw - 64px)) !important; width: auto !important; }
				.vobiz-workdesk-modal .modal-content, .vobiz-workdesk-modal .modal-body, .vobiz-workdesk-modal .form-layout, .vobiz-workdesk-modal .form-page, .vobiz-workdesk-modal .form-section, .vobiz-workdesk-modal .section-body { max-width: 100%; min-width: 0; overflow-x: hidden; }
				.vobiz-workdesk-modal .modal-body { overflow-x: hidden; }
				.vobiz-workdesk-modal .modal-body .form-column, .vobiz-workdesk-modal .modal-body .frappe-control, .vobiz-workdesk-modal .modal-body [data-fieldname="details"] { max-width: 100%; min-width: 0; overflow-x: hidden; }
				.vobiz-detail-dialog, .vobiz-detail-dialog * { box-sizing: border-box; max-width: 100%; }
				.vobiz-detail-dialog { overflow-x: hidden; width: 100%; }
				.vobiz-workdesk { max-width: 100%; min-height: 520px; min-width: 0; overflow-x: hidden; }
				.vobiz-workdesk-top { margin-bottom: 14px; }
				.vobiz-workdesk-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-start; margin-top: 10px; }
				.vobiz-workdesk-actions .btn { white-space: nowrap; }
				.vobiz-workdesk-title { min-width: 0; }
				.vobiz-workdesk-title h3 { font-size: 18px; font-weight: 800; margin: 0 0 4px; overflow-wrap: anywhere; }
				.vobiz-call-route { align-items: center; color: #4b5563; display: flex; flex-wrap: wrap; font-size: 12px; gap: 8px; margin-top: 8px; }
				.vobiz-call-route-chip { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 6px; font-weight: 700; max-width: 100%; overflow-wrap: anywhere; padding: 4px 8px; }
				.vobiz-call-route-icon { color: #059669; }
				.vobiz-workdesk-grid { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
				.vobiz-workdesk-card { border: 1px solid #eef0f3; border-radius: 8px; min-width: 0; overflow-x: hidden; padding: 12px; }
				.vobiz-workdesk-wide { grid-column: 1 / -1; }
				.vobiz-workdesk-card h4 { font-size: 13px; font-weight: 800; margin: 0 0 10px; }
				.vobiz-field-grid { display: grid; gap: 10px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
				.vobiz-field { background: #f9fafb; border-radius: 6px; min-height: 54px; padding: 8px; }
				.vobiz-field-label { color: #6b7280; font-size: 11px; font-weight: 700; margin-bottom: 4px; }
				.vobiz-field-value { font-weight: 700; overflow-wrap: anywhere; }
				.vobiz-related-row { align-items: center; border-bottom: 1px solid #eef0f3; display: grid; gap: 10px; grid-template-columns: minmax(0, 1fr) auto; padding: 8px 0; }
				.vobiz-related-row:last-child { border-bottom: 0; }
				.vobiz-related-title { font-weight: 700; overflow-wrap: anywhere; }
				.vobiz-related-meta { color: #6b7280; font-size: 12px; overflow-wrap: anywhere; }
				.vobiz-clinical-history { display: grid; gap: 12px; }
				.vobiz-clinical-card { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; }
				.vobiz-clinical-head { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; margin-bottom: 10px; }
				.vobiz-clinical-head span { color: #6b7280; font-size: 12px; }
				.vobiz-clinical-section { border-top: 1px solid #f0f2f5; padding: 9px 0; }
				.vobiz-clinical-label { color: #374151; font-size: 12px; font-weight: 800; margin-bottom: 4px; }
				.vobiz-clinical-text { color: #4b5563; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
				.vobiz-clinical-med-table { margin-bottom: 0; table-layout: fixed; }
				.vobiz-clinical-med-table th { color: #6b7280; font-size: 11px; font-weight: 800; }
				.vobiz-clinical-med-table td { font-size: 12px; white-space: normal; word-break: break-word; }
				.vobiz-empty { color: #6b7280; padding: 12px 0; }
				.vobiz-wa-chat-list { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 8px; display: grid; gap: 8px; margin-top: 12px; max-height: 420px; min-width: 0; overflow-x: hidden; overflow-y: auto; padding: 10px; width: 100%; }
				.vobiz-wa-loader { color: #64748b; cursor: pointer; font-size: 12px; font-weight: 700; padding: 6px; text-align: center; }
				.vobiz-wa-message { border: 1px solid #eef0f3; border-radius: 8px; max-width: min(82%, 860px); min-width: 0; overflow: hidden; padding: 8px 10px; }
				.vobiz-wa-message.inbound { background: #fff; justify-self: start; }
				.vobiz-wa-message.outbound { background: #ecfdf5; justify-self: end; }
				.vobiz-wa-message-meta { color: #6b7280; font-size: 11px; font-weight: 700; margin-bottom: 4px; }
				.vobiz-wa-message-body { font-size: 13px; white-space: pre-wrap; word-break: break-word; }
				.vobiz-wa-delivery-status { align-items: center; color: #64748b; display: flex; font-size: 11px; gap: 4px; justify-content: flex-end; margin-top: 4px; }
				.vobiz-wa-delivery-status svg { height: 12px; width: 18px; }
				.vobiz-wa-delivery-status.is-read { color: #0369a1; }
				.vobiz-wa-delivery-status.is-failed { color: #b91c1c; }
				.vobiz-wa-media { display: block; margin-top: 6px; }
				.vobiz-wa-image { border-radius: 8px; display: block; height: auto; max-height: 360px; max-width: 260px; object-fit: contain; width: auto; }
				.vobiz-wa-media-link { align-items: center; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; display: inline-flex; gap: 8px; padding: 8px 10px; text-decoration: none; }
				.vobiz-wa-icon-btn:disabled { opacity: .45; cursor: not-allowed; }
				.vobiz-wa-composer { align-items: center; background: #fff; border: 1px solid #e5e7eb; border-radius: 18px; box-shadow: 0 1px 6px rgba(15, 23, 42, .06); display: grid; gap: 6px; grid-template-columns: 32px 32px 32px minmax(0, 1fr) 42px; margin-top: 12px; max-width: 100%; min-width: 0; overflow: visible; padding: 8px 10px; width: 100%; }
				.vobiz-wa-icon-btn { align-items: center; background: transparent; border: 0; color: #111827; display: inline-flex; font-size: 17px; height: 32px; justify-content: center; min-width: 32px; padding: 0; width: 32px; }
				.vobiz-wa-attach-wrap, .vobiz-wa-emoji-wrap { position: relative; }
				.vobiz-wa-menu { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; bottom: 42px; box-shadow: 0 12px 30px rgba(15, 23, 42, .16); display: none; left: 0; min-width: 190px; padding: 8px; position: absolute; z-index: 10; }
				.vobiz-wa-menu.show { display: grid; gap: 4px; }
				.vobiz-wa-menu button { align-items: center; background: transparent; border: 0; border-radius: 8px; display: flex; gap: 10px; padding: 8px 10px; text-align: left; width: 100%; }
				.vobiz-wa-menu button:hover { background: #f3f4f6; }
				.vobiz-wa-emoji-menu { grid-template-columns: repeat(8, 30px); min-width: 276px; }
				.vobiz-wa-emoji-menu button { font-size: 18px; justify-content: center; padding: 4px; }
				.vobiz-wa-composer textarea { background: transparent; border: 0; box-shadow: none; height: 36px; line-height: 20px; margin: 0; max-height: 96px; min-height: 36px; min-width: 0; padding: 8px 4px; resize: none; width: 100%; }
				.vobiz-wa-composer textarea:focus { border: 0; box-shadow: none; outline: 0; }
				.vobiz-wa-send { align-items: center; background: #16a34a; border: 0; border-radius: 50%; color: #fff; display: inline-flex; font-size: 18px; height: 42px; justify-content: center; padding: 0; width: 42px; }
				.vobiz-wa-send:disabled { opacity: .65; }
				.vobiz-dialpad { align-items: center; display: grid; gap: 14px; grid-template-columns: 110px minmax(0, 1fr); }
				.vobiz-pad-grid { display: grid; gap: 8px; grid-template-columns: repeat(3, 1fr); }
				.vobiz-pad-grid button { background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 6px; font-weight: 700; height: 38px; }
				.vobiz-wave { align-items: center; display: flex; gap: 4px; height: 120px; }
				.vobiz-wave span { background: #6b7280; border-radius: 999px; display: block; width: 5px; }
				.vobiz-callback-popup { align-items: flex-start; display: grid; gap: 14px; grid-template-columns: 44px minmax(0, 1fr); }
				.vobiz-callback-icon { align-items: center; background: #ecfdf5; border: 1px solid #bbf7d0; border-radius: 50%; color: #16a34a; display: flex; font-size: 18px; height: 44px; justify-content: center; width: 44px; }
				.vobiz-callback-popup h4 { font-size: 16px; font-weight: 800; margin: 0 0 10px; }
				.vobiz-callback-row { align-items: center; border-top: 1px solid #eef0f3; display: grid; gap: 10px; grid-template-columns: 110px minmax(0, 1fr); padding: 8px 0; }
				.vobiz-callback-row span { color: #6b7280; font-size: 12px; font-weight: 700; }
				.vobiz-callback-row strong { overflow-wrap: anywhere; }
				.vobiz-template-card { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 8px; display: grid; gap: 8px; margin-top: 10px; padding: 10px; white-space: pre-wrap; word-break: break-word; }
				@media (max-width: 1100px) {
					.vobiz-stats, .vobiz-layout, .vobiz-context-grid, .vobiz-workdesk-grid, .vobiz-field-grid { grid-template-columns: 1fr; }
					.vobiz-console { padding: 14px; }
					.vobiz-workdesk-top { display: block; }
					.vobiz-workdesk-actions { justify-content: flex-start; margin-top: 10px; }
					.vobiz-wa-composer { grid-template-columns: 30px 30px 30px minmax(0, 1fr) 40px; padding: 8px; }
				}
				@media (max-width: 700px) {
					.vobiz-workdesk-modal .modal-dialog { max-width: calc(100vw - 20px) !important; }
					.vobiz-wa-composer { border-radius: 14px; gap: 4px; grid-template-columns: 28px 28px 28px minmax(0, 1fr) 38px; padding: 7px; }
					.vobiz-wa-icon-btn { font-size: 15px; height: 28px; min-width: 28px; width: 28px; }
					.vobiz-wa-send { height: 38px; width: 38px; }
					.vobiz-wa-menu { left: auto; right: 0; }
				}

                /* Responsive controls and independently scrollable data tables. */
                .vobiz-console *, .vobiz-workdesk * { min-width: 0; }
                .vobiz-table-wrap { max-width: 100%; overscroll-behavior-x: contain; }
                .vobiz-table { min-width: 1600px; }
                .vobiz-performance-table { min-width: 640px; }
                @media (max-width: 1100px) {
                    .vobiz-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
                    .vobiz-console-head, .vobiz-section-title, .vobiz-dialer-control { flex-wrap: wrap; gap: 12px; }
                    .vobiz-queue-tools { flex-wrap: wrap; min-width: 0; max-width: 100%; }
                }
                @media (max-width: 700px) {
                    .vobiz-console { padding: 10px; }
                    .vobiz-console-head, .vobiz-section-title, .vobiz-dialer-control, .vobiz-pagination, .vobiz-performance-head { align-items: stretch; flex-direction: column; gap: 10px; }
                    .vobiz-head-actions, .vobiz-actions, .vobiz-call-controls, .vobiz-page-controls { flex-wrap: wrap; justify-content: flex-start; }
                    .vobiz-head-active-call { width: 100%; max-width: 100%; }
                    .vobiz-head-call-copy { flex: 1; }
                    .vobiz-stats, .vobiz-perf-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
                    .vobiz-stat, .vobiz-band { padding: 10px; }
                    .vobiz-stat strong { font-size: 24px; }
                    .vobiz-queue-tools { width: 100%; justify-content: flex-start; }
                    .vobiz-queue-tools select, .vobiz-queue-tools input, .vobiz-queue-tools input.form-control { flex: 1 1 140px; width: 100%; min-width: 0; max-width: 100%; }
                    .vobiz-console .btn, .vobiz-workdesk .btn, .vobiz-console select { min-height: 44px; }
                    .vobiz-console input, .vobiz-console select, .vobiz-workdesk input, .vobiz-workdesk select, .vobiz-workdesk textarea { font-size: 16px; }
                    .vobiz-history-row, .vobiz-missed-row-grid { grid-template-columns: minmax(0, 1fr); }
                    .vobiz-detail-head, .vobiz-missed-row-head, .vobiz-softphone { flex-wrap: wrap; gap: 8px; }
                    .vobiz-workdesk { min-height: 0; }
                    .vobiz-workdesk-modal .modal-body { padding: 10px; }
                    .vobiz-wa-message { max-width: 96%; }
                    .vobiz-wa-composer { grid-template-columns: 44px 44px 44px minmax(0, 1fr); position: relative; }
                    .vobiz-wa-composer textarea { grid-row: 1; grid-column: 1 / -1; font-size: 16px; }
                    .vobiz-wa-icon-btn { height: 44px; width: 44px; }
                    .vobiz-wa-send { justify-self: end; height: 44px; width: 44px; }
                    .vobiz-wa-attach-wrap, .vobiz-wa-emoji-wrap { position: static; }
                    .vobiz-wa-menu { left: 0; right: auto; min-width: 0; max-width: calc(100vw - 64px); }
                    .vobiz-wa-emoji-menu { grid-template-columns: repeat(6, 30px); }
                    .vobiz-wa-composer audio, .vobiz-workdesk audio { max-width: 100%; }
                }
			</style>
		`);
	}

	bind() {
		const $main = this.page.main;
        $main.on('click', '[data-console-view]', (e) => {
            this.switch_console_view($(e.currentTarget).attr('data-console-view'));
        });
        $main.on('click', '[data-action="ndr-filters"]', () => this.open_ndr_filters());
        $main.on('click', '[data-action="ndr-history"]', e => {
            e.stopPropagation();
            const row = this.state.encounters[Number($(e.currentTarget).attr('data-row-index'))];
            if (!row) return;
            frappe.call({method: 'vobiz_click_to_call.api.ndr_outcomes.history', args: {encounter: row.name}})
                .then(r => {
                    const escape = frappe.utils.escape_html;
                    const content = (r.message || []).map(h =>
                        '<div><strong>' + escape(h.tag) + '</strong> — ' + escape(h.agent) +
                        ' — ' + escape(String(h.creation)) + '<p>' + escape(h.notes || '') +
                        '</p><p>' + __('Follow-up At') + ': ' + escape(String(h.follow_up_at || '—')) + '</p></div>').join('<hr>');
                    frappe.msgprint({title: __('NDR Interaction History'), message: content || __('No previous outcomes')});
                });
        });
        $main.on('click', '[data-ndr-value-filter]', e => {
            e.preventDefault();
            e.stopPropagation();
            this.apply_ndr_value_filter($(e.currentTarget).attr('data-ndr-value-filter'),
                Number($(e.currentTarget).attr('data-row-index')));
        });
        $main.on('click', '[data-action="clear-ndr-filters"]', () => {
            const group = this.ndr_filter_group;
            if (!group) return;
            group.clear_filters();
            group.toggle_empty_filters(true);
            group.update_filter_button();
            group.on_change();
            group.hide_popover();
        });
        $main.on('change', '[data-role="ndr-sort"]', e => {
            if (this.state.console_view !== 'ndr') return;
            const value = $(e.currentTarget).val();
            const split = value.lastIndexOf('_');
            this.state.encounter_sort_by = value.slice(0, split);
            this.state.encounter_sort_order = value.slice(split + 1);
            this.state.encounter_page = 1;
            this.load_encounters();
        });
        $main.on('click', '[data-action="encounter-settings"]', () => frappe.set_route('Form', 'Vobiz Settings'));
        $main.on('click', '[data-action="refresh-encounters"]', () => this.load_encounters());
        $main.on('click', '[data-action="encounter-prev"], [data-action="encounter-next"]', (e) => {
            const next = $(e.currentTarget).attr('data-action') === 'encounter-next';
            if (next && !this.state.encounter_has_more) return;
            this.state.encounter_page = Math.max(1, this.state.encounter_page + (next ? 1 : -1));
            this.load_encounters();
        });
        $main.on('input', '[data-role="encounter-search"]', () => {
            clearTimeout(this.encounter_search_timer);
            this.state.encounter_page = 1;
            this.encounter_search_timer = setTimeout(() => this.load_encounters(), 300);
        });
		$main.on('click', '[data-action="refresh"]', () => this.load());
		$main.on('click', '[data-action="open-analytics"]', () => frappe.set_route('vobiz-agent-analytics'));
		$main.on('click', '[data-action="end-active-call"]', () => this.end_header_active_call());
		$main.on('click', '[data-action="toggle-auto"]', () => this.toggle_auto_dial());
		$main.on('click', '[data-action="auto-report"]', () => this.open_auto_dial_report());
		$main.on('click', '[data-action="open-filters"]', () => this.open_filter_popover());
		$main.on('click', '[data-action="queue-page-prev"]', () => this.change_queue_page(-1));
		$main.on('click', '[data-action="queue-page-next"]', () => this.change_queue_page(1));
		$main.on('click', '[data-action="call-row"]', (e) => {
			e.stopPropagation();
            if ($(e.currentTarget).closest('[data-role="encounter-table"]').length) {
                this.call_encounter_row($(e.currentTarget).closest('tr').data('index'));
                return;
            }
			this.call_row($(e.currentTarget).closest('tr').data('index'));
		});
		$main.on('click', '[data-action="open-missed-calls"]', (e) => {
			e.stopPropagation();
			this.open_missed_calls($(e.currentTarget).closest('tr').data('index'));
		});
		$main.on('click', '[data-action="open-whatsapp-row"]', (e) => {
			e.stopPropagation();
			this.open_queue_whatsapp($(e.currentTarget).closest('tr').data('index'));
		});
		$main.on('click', '[data-action="select-row"]', (e) => this.select_row($(e.currentTarget).data('index')));
		$main.on('click', '[data-action="call-selected"]', () => this.call_selected());
		$main.on('click', '[data-action="open-reference"]', () => this.open_reference());
		$main.on('click', '[data-action="cancel-call"]', () => this.cancel_call());
		$main.on('click', '[data-action="save-disposition"]', () => this.save_disposition());
		$main.on('change', '[data-role="lead-status"]', () => this.refresh_lead_disposition_options());
		$main.on('click', '[data-tab]', (e) => this.show_tab($(e.currentTarget).data('tab')));
		$main.on('change', '[data-role="check-all"]', (e) => {
			const checked = e.currentTarget.checked;
			$main.find('[data-role="row-check"]').each((_, el) => {
				const row = this.state.queue[$(el).closest('tr').data('index')];
				const key = this.queue_row_key(row);
				if (key) {
					if (checked) {
						this.state.selected_queue_keys.add(key);
					} else {
						this.state.selected_queue_keys.delete(key);
					}
				}
				$(el).prop('checked', checked);
			});
			this.update_selected_count();
		});
		$main.on('change', '[data-role="row-check"]', (e) => {
			const row = this.state.queue[$(e.currentTarget).closest('tr').data('index')];
			const key = this.queue_row_key(row);
			if (key) {
				if (e.currentTarget.checked) {
					this.state.selected_queue_keys.add(key);
				} else {
					this.state.selected_queue_keys.delete(key);
				}
			}
			this.update_selected_count();
		});
		$main.on('click', '[data-role="row-check"]', (e) => e.stopPropagation());
		$main.on('input', '[data-role="search"]', () => this.queue_search_changed());
		$main.on('change', '[data-role="queue-source-filter"]', () => {
			this.state.queue_source_filter = this.page.main.find('[data-role="queue-source-filter"]').val() || '';
			this.state.queue_filters = [];
			this.state.queue_page = 1;
			this.state.selected_queue_keys.clear();
			this.load();
		});
		$main.on('change', '[data-role="queue-sort"]', () => {
			this.state.queue_sort_by = (this.page.main.find('[data-role="queue-sort"]').val() || 'creation_desc').trim();
			this.state.queue_page = 1;
			this.state.selected_queue_keys.clear();
			this.load();
		});
		$main.on('change', '[data-role="queue-page-size"]', () => {
			this.state.queue_page_size = parseInt(this.page.main.find('[data-role="queue-page-size"]').val(), 10) || 25;
			this.state.queue_page = 1;
			this.load();
		});
		$(document).on('visibilitychange.vobiz-agent-console', () => {
			if (!document.hidden && this.is_console_visible()) {
				this.start_console_heartbeat();
				this.schedule_whatsapp_sync(0);
			} else {
				this.stop_whatsapp_sync();
			}
		});
		$(document).on('vobiz_availability_changed.vobiz-agent-console', (event, data) => {
			this.render_availability(data || {}, this.state.active_call || {});
		});
		$(document).on('page-change.vobiz-agent-console route-change.vobiz-agent-console', () => {
			setTimeout(() => {
				if (!this.is_console_visible()) {
					this.stop_console_heartbeat();
				}
			}, 0);
		});
		window.addEventListener('pagehide', () => {
			this.stop_console_heartbeat();
		});
		this.bind_activity_tracking();
	}

	load() {
		if (!this.is_console_visible()) {
			this.stop_console_heartbeat();
			return;
		}
		if (this.load_in_flight) {
			this.queue_reload_pending = true;
			return;
		}
		this.load_in_flight = true;
		const search = (this.page.main.find('[data-role="search"]').val() || '').trim();
		const queue_source_filter = this.state.queue_source_filter || '';
		const sort_by = (this.state.queue_sort_by || this.page.main.find('[data-role="queue-sort"]').val() || 'creation_desc').trim();
		this.state.queue_sort_by = sort_by;
		const requested_filters = JSON.stringify(this.state.queue_filters || []);
		const request = frappe.call('vobiz_click_to_call.api.console.get_agent_console_data', {
            include_queue: this.available_views?.queue && this.state.console_view === 'queue' ? 1 : 0,
			limit: this.state.queue_page_size || 25,
			limit_start: Math.max(0, ((this.state.queue_page || 1) - 1) * (this.state.queue_page_size || 25)),
			search,
			queue_source_filter,
			sort_by,
			filters: requested_filters
		}).then((r) => {
			if (queue_source_filter !== (this.state.queue_source_filter || '') ||
				requested_filters !== JSON.stringify(this.state.queue_filters || [])) {
				this.queue_reload_pending = true;
				return;
			}
			const data = r.message || {};
			this.state.queue = this.available_views?.queue && this.state.console_view === 'queue' ? (data.queue || []) : [];
			this.state.queue_has_more = Boolean((data.queue_pagination || {}).has_more);
			this.state.queue_meta = Object.assign(this.default_queue_meta(), data.queue_meta || {});
			this.prune_selected_queue_keys();
			if (this.reset_filter_group_if_doctype_changed()) {
				// Fetch with restored filters before displaying or auto-dialing rows.
				this.queue_reload_pending = true;
				return;
			}
			this.state.external_calls_only = Boolean(data.external_calls_only);
			this.state.active_call = data.active_call || null;
			this.state.dispositions = data.dispositions || [];
            this.check_pending_ndr_outcomes();
			this.state.patient_followup_status_options = data.patient_followup_status_options || [];
			this.state.ai_disposition_enabled = Boolean(data.ai_disposition_enabled);
			if (!this.state.lead_disposition_context || !this.state.lead_disposition_context.name) {
				this.state.lead_disposition_context = { options: (data.dispositions || []).map(value => ({ name: value })) };
			}
			this.render_availability(data.availability || {}, data.active_call || {});
			this.render_queue();
			this.render_filter_button();
			this.render_dispositions();
			this.render_manual_disposition_visibility();
			this.render_active_call();
			this.refresh_workdesk_live_call();
			this.render_auto_toggle();
			this.refresh_auto_dial_current();
			this.render_auto_live();
			this.maybe_continue_auto_dial();
			if (!this.state.selected && this.state.queue.length) {
				this.select_row(0);
			}
			this.restore_workdesk_dialog();
		});
		request.always(() => {
			this.load_in_flight = false;
			if (this.queue_reload_pending) {
				this.queue_reload_pending = false;
				this.load();
			}
		});
	}

	queue_search_changed() {
		clearTimeout(this.search_timer);
		this.state.queue_page = 1;
		this.search_timer = setTimeout(() => this.load(), 300);
	}

	on_page_show() {
        this.load_encounter_views();
		this.schedule_whatsapp_sync(0);
		this.state.restore_checked = false;
		this.note_agent_activity();
		this.start_console_heartbeat();
		this.load();
		this.restore_workdesk_dialog();
	}

	on_page_hide() {
		this.stop_whatsapp_sync();
		this.stop_console_heartbeat();
	}

	start_polling() {
		clearInterval(this.poller);
		this.poller = setInterval(() => this.load(), 30000);
		$(window).one('beforeunload', () => {
			clearInterval(this.poller);
			clearInterval(this.timer);
			clearTimeout(this.search_timer);
			clearTimeout(this.idle_timer);
			this.stop_console_heartbeat();
			this.unbind_realtime();
			$(document).off('visibilitychange.vobiz-agent-console vobiz_availability_changed.vobiz-agent-console page-change.vobiz-agent-console route-change.vobiz-agent-console mousemove.vobiz-agent-console keydown.vobiz-agent-console click.vobiz-agent-console scroll.vobiz-agent-console touchstart.vobiz-agent-console');
		});
	}

	start_console_heartbeat() {
		if (!this.is_console_visible() || this.is_idle_offline) return;
		this.send_console_heartbeat();
		clearInterval(this.heartbeat_timer);
		this.heartbeat_timer = setInterval(() => {
			if (this.is_console_visible() && !this.is_idle_offline) {
				this.send_console_heartbeat();
			}
		}, 25000);
	}

	stop_console_heartbeat() {
		clearInterval(this.heartbeat_timer);
		this.heartbeat_timer = null;
	}

	send_console_heartbeat() {
		if (this.heartbeat_in_flight) return;
		const now = Date.now();
		if (now - this.last_heartbeat_at < 20000) return;
		this.heartbeat_in_flight = true;
		this.last_heartbeat_at = now;
		const done = () => {
			this.heartbeat_in_flight = false;
		};
		const request = frappe.call({
			method: 'vobiz_click_to_call.api.console.heartbeat_agent_console',
			type: 'POST',
			freeze: false,
			args: { tab_id: this.attendance_tab_id },
			callback: done,
			error: done
		});
		if (request && typeof request.finally === 'function') {
			request.finally(done);
		} else if (request && typeof request.always === 'function') {
			request.always(done);
		}
	}

	mark_console_offline(useKeepalive) {
		const url = '/api/method/vobiz_click_to_call.api.console.mark_agent_console_offline';
		if (useKeepalive && window.fetch) {
			const body = new URLSearchParams();
			body.set('tab_id', this.attendance_tab_id);
			fetch(url, {
				method: 'POST',
				keepalive: true,
				headers: { 'X-Frappe-CSRF-Token': frappe.csrf_token || '' },
				body,
				credentials: 'same-origin'
			}).catch(() => {});
			return;
		}
		frappe.call({
			method: 'vobiz_click_to_call.api.console.mark_agent_console_offline',
			type: 'POST',
			freeze: false,
			args: { tab_id: this.attendance_tab_id }
		});
	}

	get_attendance_tab_id() {
		const key = 'vobiz_agent_console_tab_id';
		try {
			let value = window.sessionStorage && window.sessionStorage.getItem(key);
			if (!value) {
				value = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
				window.sessionStorage.setItem(key, value);
			}
			return value;
		} catch (e) {
			return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		}
	}

	bind_activity_tracking() {
		const events = 'mousemove.vobiz-agent-console keydown.vobiz-agent-console click.vobiz-agent-console scroll.vobiz-agent-console touchstart.vobiz-agent-console';
		$(document).on(events, () => this.note_agent_activity());
		this.reset_idle_timer();
	}

	note_agent_activity() {
		if (!this.is_console_visible()) return;
		if (this.is_idle_offline) {
			this.is_idle_offline = false;
			this.start_console_heartbeat();
		}
		this.reset_idle_timer();
	}

	reset_idle_timer() {
		clearTimeout(this.idle_timer);
		if (!this.is_console_visible()) return;
		this.idle_timer = setTimeout(() => this.mark_idle_offline(), VOBIZ_AGENT_IDLE_MS);
	}

	mark_idle_offline() {
		if (!this.is_console_visible()) return;
		this.is_idle_offline = true;
		this.stop_console_heartbeat();
		this.mark_console_offline();
	}

	bind_realtime() {
		if (!frappe.realtime || this.callback_handler) return;
		this.callback_handler = (payload) => this.handle_customer_callback(payload || {});
		this.patient_routed_handler = (payload) => this.handle_patient_routed_call(payload || {});
		this.call_disconnected_handler = (payload) => this.handle_call_disconnected(payload || {});
		this.whatsapp_message_handler = (payload) => this.handle_whatsapp_message(payload || {});
		this.whatsapp_status_handler = (payload) => this.handle_whatsapp_status(payload || {});
		frappe.realtime.on('vobiz_customer_callback', this.callback_handler);
		frappe.realtime.on('vobiz_patient_routed_call', this.patient_routed_handler);
		frappe.realtime.on('vobiz_call_disconnected', this.call_disconnected_handler);
        this.call_outcome_handler = payload => this.handle_call_outcome_corrected(payload || {});
        frappe.realtime.on('vobiz_call_outcome_corrected', this.call_outcome_handler);
		frappe.realtime.on('wa_chat_new_message', this.whatsapp_message_handler);
		frappe.realtime.on('wa_chat_message_status_updated', this.whatsapp_status_handler);
	}

    handle_call_outcome_corrected(payload) {
        if (!payload.name || !this.is_terminal_status(payload.status)) return;
        const matches = call => call && call.name === payload.name;
        const calls = [this.state.workdesk_live_call, this.state.active_call,
            (this.state.active_call || {}).last_call];
        calls.filter(matches).forEach(call => Object.assign(call, payload));
        const queued = this.pending_post_call_dispositions && this.pending_post_call_dispositions.get(payload.name);
        if (queued && matches(queued[0])) Object.assign(queued[0], payload);
        const current = this.post_call_disposition;
        if (current && current.call_log === payload.name && current.dialog) {
            current.dialog.$wrapper.find('[data-role="call-outcome"]').text(payload.status);
        }
        if (matches(this.state.workdesk_live_call) || matches((this.state.active_call || {}).last_call)) {
            this.render_workdesk_live_call();
        }
        // No disconnect handler, queue advancement, dialog creation or new call.
    }

	unbind_realtime() {
        if (frappe.realtime && frappe.realtime.off && this.call_outcome_handler) {
            frappe.realtime.off('vobiz_call_outcome_corrected', this.call_outcome_handler);
        }
        this.call_outcome_handler = null;
		this.stop_whatsapp_sync();
		if (frappe.realtime && this.whatsapp_message_handler && frappe.realtime.off) {
			frappe.realtime.off('wa_chat_new_message', this.whatsapp_message_handler);
		}
		this.whatsapp_message_handler = null;
		if (frappe.realtime && this.whatsapp_status_handler && frappe.realtime.off) {
			frappe.realtime.off('wa_chat_message_status_updated', this.whatsapp_status_handler);
		}
		this.whatsapp_status_handler = null;
		if (frappe.realtime && this.callback_handler && frappe.realtime.off) {
			frappe.realtime.off('vobiz_customer_callback', this.callback_handler);
		}
		if (frappe.realtime && this.patient_routed_handler && frappe.realtime.off) {
			frappe.realtime.off('vobiz_patient_routed_call', this.patient_routed_handler);
		}
		if (frappe.realtime && this.call_disconnected_handler && frappe.realtime.off) {
			frappe.realtime.off('vobiz_call_disconnected', this.call_disconnected_handler);
		}
		this.callback_handler = null;
		this.patient_routed_handler = null;
		this.call_disconnected_handler = null;
	}

	is_console_visible() {
		const route = frappe.get_route ? frappe.get_route() : [];
		const routeText = route.join('/');
		return routeText === 'vobiz-agent-console' || window.location.pathname.includes('/app/vobiz-agent-console');
	}

	handle_customer_callback(payload) {
		if (!this.is_console_visible()) return;
		if (!payload.call_log || this.state.last_callback_call_log === payload.call_log) return;
		this.state.last_callback_call_log = payload.call_log;
		this.load();
		this.show_customer_callback_popup(payload);
	}

	show_customer_callback_popup(payload) {
		if (this.callback_dialog) {
			this.callback_dialog.hide();
		}
		const reference = [payload.reference_doctype, payload.reference_name].filter(Boolean).join(' ');
		const dialog = new frappe.ui.Dialog({
			title: __('Customer Callback'),
			fields: [{
				fieldname: 'details',
				fieldtype: 'HTML',
				options: `
					<div class="vobiz-callback-popup">
						<div class="vobiz-callback-icon"><i class="fa fa-phone"></i></div>
						<div>
							<h4>${__('Incoming customer callback')}</h4>
							<div class="vobiz-callback-row"><span>${__('Customer')}</span><strong>${frappe.utils.escape_html(payload.customer_number || '-')}</strong></div>
							<div class="vobiz-callback-row"><span>${__('Called DID')}</span><strong>${frappe.utils.escape_html(payload.did_number || '-')}</strong></div>
							<div class="vobiz-callback-row"><span>${__('Lead')}</span><strong>${frappe.utils.escape_html(reference || payload.crm_lead || '-')}</strong></div>
						</div>
					</div>
				`
			}],
			primary_action_label: __('Open Workdesk'),
			primary_action: () => {
				dialog.hide();
				this.open_callback_workdesk(payload);
			}
		});
		this.callback_dialog = dialog;
		dialog.get_close_btn().show();
		dialog.show();
	}

	open_callback_workdesk(payload) {
		if (!payload.reference_doctype || !payload.reference_name) return;
		const existing = (this.state.queue || []).find(row => row.doctype === payload.reference_doctype && row.name === payload.reference_name);
		const row = existing || {
			doctype: payload.reference_doctype,
			name: payload.reference_name,
			title: payload.reference_name,
			phone: payload.customer_number || ''
		};
		frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
			reference_doctype: row.doctype,
			reference_name: row.name,
			lite: 1
		}).then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.open_detail_dialog(row, r.message || {});
		});
	}

	handle_patient_routed_call(payload) {
		if (!this.is_console_visible()) return;
		const key = payload.call_log || `${payload.patient || ''}:${payload.customer_number || ''}`;
		if (!payload.patient || this.state.last_patient_routed_call === key) return;
		this.state.last_patient_routed_call = key;
		this.load();
		this.show_patient_routed_popup(payload);
	}

	show_patient_routed_popup(payload) {
		if (this.patient_routed_dialog) {
			this.patient_routed_dialog.hide();
		}
		const dialog = new frappe.ui.Dialog({
			title: __('Incoming Patient Call'),
			fields: [{
				fieldname: 'details',
				fieldtype: 'HTML',
				options: `
					<div class="vobiz-callback-popup">
						<div class="vobiz-callback-icon"><i class="fa fa-phone"></i></div>
						<div>
							<h4>${__('Patient call routed to you')}</h4>
							<div class="vobiz-callback-row"><span>${__('Patient')}</span><strong>${frappe.utils.escape_html(payload.patient_name || payload.patient || '-')}</strong></div>
							<div class="vobiz-callback-row"><span>${__('Caller')}</span><strong>${frappe.utils.escape_html(payload.customer_number || '-')}</strong></div>
							<div class="vobiz-callback-row"><span>${__('Department')}</span><strong>${frappe.utils.escape_html(payload.medical_department || '-')}</strong></div>
							<div class="vobiz-callback-row"><span>${__('Follow-up ID')}</span><strong>${frappe.utils.escape_html(payload.sr_followup_id || '-')}</strong></div>
						</div>
					</div>
				`
			}],
			primary_action_label: __('Open Workdesk'),
			primary_action: () => {
				dialog.hide();
				this.open_patient_routed_workdesk(payload);
			},
			secondary_action_label: __('Open Patient'),
			secondary_action: () => {
				dialog.hide();
				frappe.set_route('Form', 'Patient', payload.patient);
			}
		});
		this.patient_routed_dialog = dialog;
		dialog.get_close_btn().show();
		dialog.show();
	}

	open_patient_routed_workdesk(payload) {
		if (!payload.patient) return;
		const existing = (this.state.queue || []).find(row => row.doctype === 'Patient' && row.name === payload.patient);
		const row = existing || {
			doctype: 'Patient',
			name: payload.patient,
			title: payload.patient_name || payload.patient,
			phone: payload.customer_number || ''
		};
		frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
			reference_doctype: 'Patient',
			reference_name: payload.patient,
			lite: 1
		}).then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.open_detail_dialog(row, r.message || {});
		});
	}

	render_availability(capability, active_call) {
		const status = active_call && active_call.name
			? 'Busy'
			: (capability.availability_status || (capability.can_call ? 'Available' : 'Offline'));
		const colors = {
			Available: '#16a34a',
			Busy: '#f97316',
			Away: '#d6a000',
			Offline: '#8d99a6'
		};
		const labels = { Away: __('Break') };
		this.page.main.find('[data-role="availability"]').text(labels[status] || __(status));
		this.page.main.find('.vobiz-state-dot').css('background', colors[status] || '#8d99a6');
	}

	render_queue() {
		this.render_queue_meta();
		const filteredRows = this.filtered_queue_rows();
		this.clamp_queue_page(filteredRows.length);
		this.page.main.find('[data-role="queue-page-size"]').val(String(this.state.queue_page_size || 25));
		const rows = this.paginated_queue_rows(filteredRows);
		this.page.main.find('[data-role="queue"]').html(rows.map(row => this.row_html(row)).join('') || `
			<tr><td colspan="${this.queue_colspan()}" class="text-muted text-center">${frappe.utils.escape_html(this.queue_meta_value('empty_message'))}</td></tr>
		`);
		this.render_queue_pagination(filteredRows.length);
		if (typeof document !== 'undefined') $(document).trigger('vobiz-queue', [this, rows]);
		this.update_selected_count();
	}

	visible_queue_rows() {
		return this.paginated_queue_rows(this.filtered_queue_rows());
	}

	filtered_queue_rows() {
		const query = (this.page.main.find('[data-role="search"]').val() || '').trim().toLowerCase();
		const rows = this.state.queue
			.map((row, index) => ({ ...row, index }))
			.filter(row => !query || [row.name, row.patient_id, row.title, row.company, row.phone, row.owner, row.status, row.next_action, row.team, row.sr_medical_department, row.sr_dpt_disease, row.sr_dpt_language, row.sr_followup_id, row.sr_followup_day, row.missed_call_status, row.missed_call_time, row.whatsapp_last_message_preview].join(' ').toLowerCase().includes(query));
		return this.new_missed_calls_first(rows);
	}

	new_missed_calls_first(rows) {
		return (rows || []).slice().sort((a, b) => {
			const aNew = this.is_new_missed_call(a);
			const bNew = this.is_new_missed_call(b);
			if (aNew !== bNew) {
				return aNew ? -1 : 1;
			}
			if (aNew && bNew) {
				return String(b.missed_call_time || '').localeCompare(String(a.missed_call_time || ''));
			}
			return (a.index || 0) - (b.index || 0);
		});
	}

	paginated_queue_rows(rows) {
		return rows || [];
	}

	clamp_queue_page(totalRows) {
		this.state.queue_page = Math.max(1, this.state.queue_page || 1);
	}

	change_queue_page(delta) {
		if (delta > 0 && !this.state.queue_has_more) return;
		this.state.queue_page = Math.max(1, (this.state.queue_page || 1) + delta);
		this.load();
	}

	render_queue_pagination(totalRows) {
		const pageSize = this.state.queue_page_size || 25;
		const page = this.state.queue_page || 1;
		const start = totalRows ? ((page - 1) * pageSize) + 1 : 0;
		const end = totalRows ? start + totalRows - 1 : 0;
		this.page.main.find('[data-role="queue-page-summary"]').text(
			totalRows
				? __('Showing {0}-{1}', [start, end])
				: __('No records')
		);
		this.page.main.find('[data-role="queue-page-number"]').text(__('Page {0}', [page]));
		this.page.main.find('[data-action="queue-page-prev"]').prop('disabled', page <= 1);
		this.page.main.find('[data-action="queue-page-next"]').prop('disabled', !this.state.queue_has_more);
	}

	render_queue_meta() {
		const meta = this.state.queue_meta || this.default_queue_meta();
		this.page.main.find('[data-role="queue-title"]').text(meta.title || __('Lead Queue'));
		this.page.main.find('[data-role="queue-id-label"]').text(meta.id_label || __('CRM Lead ID'));
		this.page.main.find('.vobiz-patient-col').toggleClass('hidden', (meta.doctype || '') !== 'Patient');
		this.page.main.find('.vobiz-team-col').toggleClass('hidden', (meta.doctype || '') === 'Patient');
		this.page.main.find('.vobiz-lead-owner-col').toggleClass('hidden', (meta.doctype || '') === 'Patient');
		this.render_queue_sort(meta);
		this.render_queue_source_filter(meta);
	}

	queue_colspan() {
		const meta = this.state.queue_meta || this.default_queue_meta();
		return (meta.doctype || '') === 'Patient' ? 16 : 13;
	}

	queue_filter_storage_key(scope = 'source') {
		return 'vobiz_console_filters:v1:' + JSON.stringify([frappe.session.user, scope]);
	}

	load_saved_queue_source() {
		try {
			const source = JSON.parse(window.localStorage.getItem(this.queue_filter_storage_key()));
			return typeof source === 'string' ? source : '';
		} catch (e) {
			return '';
		}
	}

	save_queue_filters() {
		if (!this.state.saved_filter_scope) return;
		try {
			const key = this.queue_filter_storage_key(this.state.saved_filter_scope);
			if (this.state.queue_filters.length) {
				window.localStorage.setItem(key, JSON.stringify(this.state.queue_filters));
			} else {
				window.localStorage.removeItem(key);
			}
		} catch (e) {
			// Storage may be unavailable; filtering must still work in this session.
		}
	}

	reset_filter_group_if_doctype_changed() {
		const doctype = this.queue_meta_value('doctype');
		const source = this.queue_meta_value('source');
		const scope = JSON.stringify([source, doctype]);
		this.state.queue_source_filter = source;
		try {
			window.localStorage.setItem(this.queue_filter_storage_key(), JSON.stringify(source));
		} catch (e) {}
		if (this.state.saved_filter_scope === scope) return false;
		let filters = [];
		try {
			const saved = JSON.parse(window.localStorage.getItem(this.queue_filter_storage_key(scope)));
			if (Array.isArray(saved)) {
				filters = saved.filter(f => Array.isArray(f) && f.length >= 4 &&
					typeof f[0] === 'string' && typeof f[1] === 'string' &&
					typeof f[2] === 'string');
			}
		} catch (e) {}
		const changed = JSON.stringify(filters) !== JSON.stringify(this.state.queue_filters);
		this.queue_filters_need_render = true;
		this.restoring_queue_filters = true;
		try {
			const group = this.state.filter_group;
			if (group) {
				group.hide_popover();
				group.clear_filters();
				group.doctype = doctype;
				group.parent_doctype = doctype;
			}
		} finally {
			this.restoring_queue_filters = false;
		}
		this.state.filter_doctype = doctype;
		this.state.saved_filter_scope = scope;
		this.state.queue_filters = filters;
		this.state.queue_page = 1;
		this.queue_filters_need_render = true;
		return changed;
	}

	apply_queue_filters(filters) {
		if (this.restoring_queue_filters) return;
		if (JSON.stringify(filters) === JSON.stringify(this.state.queue_filters || [])) return;
		this.state.queue_filters = filters;
		this.save_queue_filters();
		this.state.queue_page = 1;
		this.state.selected_queue_keys.clear();
		this.render_filter_button();
		this.load();
	}

	open_filter_popover() {
		const doctype = this.queue_meta_value('doctype');
		const $button = this.page.main.find('[data-action="open-filters"]');
		if (!doctype || !frappe.ui.FilterGroup) {
			frappe.msgprint(__('Filters are not available on this page.'));
			return;
		}
		if (this.queue_filter_opening || this.restoring_queue_filters) return;
		this.queue_filter_opening = true;
		frappe.model.with_doctype(doctype, () => {
			this.queue_filter_opening = false;
			if (this.queue_meta_value('doctype') !== doctype) return;
			if (!this.state.filter_group) {
				const group = new frappe.ui.FilterGroup({
					doctype,
					parent_doctype: doctype,
					filter_button: $button,
					on_change: () => {
						if (this.queue_meta_value('doctype') !== group.doctype || this.queue_filters_need_render) return;
						this.apply_queue_filters(group.get_filters());
					}
				});
				this.state.filter_group = group;
				this.queue_filters_need_render = true;
				$button.off('click');
			}
			if (this.queue_filters_need_render) {
				// Native FilterGroup expects Filter objects, not saved filter tuples.
				// Rebuild them only after its popover has created the controls.
				this.restoring_queue_filters = true;
				$button.one('shown.bs.popover', async () => {
					const group = this.state.filter_group;
					try {
						group.clear_filters();
						await group.add_filters(this.state.queue_filters);
						this.queue_filters_need_render = false;
					} finally {
						this.restoring_queue_filters = false;
						this.render_filter_button();
					}
				});
			}
			$button.popover('toggle');
		});
	}

	render_filter_button() {
		const count = (this.state.queue_filters || []).length;
		const $button = this.page.main.find('[data-action="open-filters"]');
		$button
			.toggleClass('btn-primary-light', count > 0)
			.toggleClass('btn-default', count === 0)
			.find('.button-label')
			.html(count ? __('Filters {0}', [`<span class="filter-label">${count}</span>`]) : __('Filters'));
	}

	render_queue_source_filter(meta) {
		const $filter = this.page.main.find('[data-role="queue-source-filter"]');
		const options = Array.isArray(meta.source_options) ? meta.source_options : [];
		if (options.length <= 1) {
			$filter.addClass('hidden').val('');
			return;
		}
		const current = this.state.queue_source_filter || $filter.val() || '';
		$filter.html(options.map(value => `<option value="${frappe.utils.escape_html(value)}">${frappe.utils.escape_html(value)}</option>`).join(''));
		if (current && options.includes(current)) {
			$filter.val(current);
		} else {
			$filter.val(meta.source || options[0]);
		}
		$filter.removeClass('hidden');
	}

	render_queue_sort(meta) {
		const $sort = this.page.main.find('[data-role="queue-sort"]');
		const current = this.state.queue_sort_by || $sort.val() || 'creation_desc';
		$sort.val(current);
		const isPatient = (meta.doctype || '') === 'Patient';
		$sort.find('option[value="next_follow_up_asc"]').toggleClass('hidden', isPatient);
		if (isPatient && $sort.val() === 'next_follow_up_asc') {
			this.state.queue_sort_by = 'creation_desc';
			$sort.val('creation_desc');
		}
	}

	queue_meta_value(key) {
		const meta = this.state.queue_meta || this.default_queue_meta();
		return meta[key] || this.default_queue_meta()[key] || '';
	}

	row_html(row) {
		const initials = (row.title || row.name || '?').trim().slice(0, 1).toUpperCase();
		const statusClass = String(row.status || '').split(' ')[0];
		const loading = this.state.detail_loading_key === this.detail_key(row);
		const checked = this.state.selected_queue_keys.has(this.queue_row_key(row)) ? 'checked' : '';
		return `
			<tr data-index="${row.index}" data-action="select-row">
				<td><input type="checkbox" data-role="row-check" ${checked}></td>
				<td><code>${frappe.utils.escape_html(row.name || '')}</code></td>
				<td><div class="vobiz-person"><span class="vobiz-avatar">${frappe.utils.escape_html(initials)}</span><span>${frappe.utils.escape_html(row.title || row.name || '')}</span></div></td>
				<td>${frappe.utils.escape_html(row.phone || '')}</td>
				<td>${this.missed_call_cell_html(row)}</td>
				<td>${this.whatsapp_queue_cell_html(row)}</td>
				<td class="vobiz-patient-col ${this.is_patient_queue() ? '' : 'hidden'}">${frappe.utils.escape_html(row.sr_medical_department || '')}</td>
				<td class="vobiz-patient-col ${this.is_patient_queue() ? '' : 'hidden'}">${frappe.utils.escape_html(row.sr_dpt_disease || '')}</td>
				<td class="vobiz-patient-col ${this.is_patient_queue() ? '' : 'hidden'}">${frappe.utils.escape_html(row.sr_dpt_language || '')}</td>
				<td class="vobiz-patient-col ${this.is_patient_queue() ? '' : 'hidden'}">${frappe.utils.escape_html(row.sr_followup_id || '')}</td>
				<td class="vobiz-patient-col ${this.is_patient_queue() ? '' : 'hidden'}">${frappe.utils.escape_html(row.sr_followup_day || '')}</td>
				<td class="vobiz-team-col ${this.is_patient_queue() ? 'hidden' : ''}">${frappe.utils.escape_html(row.team || '')}</td>
				<td class="vobiz-lead-owner-col ${this.is_patient_queue() ? 'hidden' : ''}">${frappe.utils.escape_html(row.owner || '')}</td>
				<td><span class="vobiz-status ${frappe.utils.escape_html(statusClass)}">${frappe.utils.escape_html(row.status || '')}</span></td>
				<td>${frappe.utils.escape_html(row.next_action || '')}</td>
				<td title="${frappe.utils.escape_html(row.modified || '')}">${frappe.utils.escape_html(this.compact_relative_time(row.modified))}</td>
				<td title="${frappe.utils.escape_html(row.creation || '')}">${frappe.utils.escape_html(this.format_datetime(row.creation))}</td>
				<td>
					<button class="btn btn-xs btn-primary" data-action="call-row" ${loading ? 'disabled' : ''}>
						<i class="fa ${loading ? 'fa-spinner fa-spin' : 'fa-phone'}"></i> ${loading ? __('Loading') : __('Details')}
					</button>
				</td>
			</tr>
		`;
	}

	missed_call_cell_html(row) {
		const count = parseInt(row.missed_call_count || 0, 10) || 0;
		const isNew = this.is_new_missed_call(row);
		const title = count
			? (isNew ? __('New missed calls: {0}', [count]) : __('Missed calls: {0}', [count]))
			: __('No missed calls');
		const content = `
			<span class="vobiz-missed-count">${frappe.utils.escape_html(String(count))}</span>
			${count ? `<span class="vobiz-missed-badge"><i class="fa fa-phone"></i></span>` : ''}
		`;
		if (!count) {
			return `
				<div class="vobiz-missed-cell vobiz-missed-empty" title="${frappe.utils.escape_html(title)}">
					${content}
				</div>
			`;
		}
		return `
			<button type="button" class="vobiz-missed-cell clickable ${isNew ? 'has-new' : ''}" data-action="open-missed-calls" title="${frappe.utils.escape_html(title)}">
				${content}
			</button>
		`;
	}

	is_recent_missed_call(value) {
		if (!value) {
			return false;
		}
		const normalized = String(value).replace(' ', 'T');
		const missedAt = new Date(normalized);
		if (Number.isNaN(missedAt.getTime())) {
			return false;
		}
		const minutes = (Date.now() - missedAt.getTime()) / 60000;
		return minutes >= 0 && minutes <= 120;
	}

	is_new_missed_call(row) {
		if (!this.is_recent_missed_call(row.missed_call_time)) {
			return false;
		}
		const key = this.detail_key(row);
		return !key || this.state.missed_call_seen[key] !== String(row.missed_call_time || '');
	}

	mark_missed_call_seen(row) {
		const key = this.detail_key(row);
		if (!key || !row.missed_call_time) return;
		this.state.missed_call_seen[key] = String(row.missed_call_time || '');
		this.save_missed_call_seen();
	}

	load_missed_call_seen() {
		try {
			return JSON.parse(window.localStorage.getItem(VOBIZ_MISSED_CALL_SEEN_KEY) || '{}') || {};
		} catch (e) {
			return {};
		}
	}

	save_missed_call_seen() {
		try {
			window.localStorage.setItem(VOBIZ_MISSED_CALL_SEEN_KEY, JSON.stringify(this.state.missed_call_seen || {}));
		} catch (e) {
			// Local storage can be blocked; in that case the cue may return after refresh.
		}
	}

	whatsapp_queue_cell_html(row) {
		if (!row.whatsapp_conversation) {
			return `<span class="vobiz-wa-empty">-</span>`;
		}
		const unread = parseInt(row.whatsapp_unread_count || 0, 10) || 0;
		const preview = row.whatsapp_last_message_preview || '';
		const title = preview
			? __('WhatsApp: {0}', [preview])
			: (unread ? __('Unread WhatsApp messages') : __('Open WhatsApp chat'));
		const className = unread ? 'has-new' : 'is-quiet';
		return `
			<button class="btn btn-xs btn-default vobiz-wa-queue ${className}" data-action="open-whatsapp-row" title="${frappe.utils.escape_html(title)}">
				<i class="fa fa-whatsapp"></i>
				${unread ? `<span class="vobiz-wa-count">${frappe.utils.escape_html(String(unread))}</span>` : `<span>${__('Chat')}</span>`}
			</button>
		`;
	}

	compact_relative_time(value) {
		if (!value) return '-';
		const raw = String(value).replace(' ', 'T');
		const date = new Date(raw);
		if (Number.isNaN(date.getTime())) return '-';

		const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (seconds < 60) return `${Math.max(seconds, 1)}s`;
		const minutes = Math.floor(seconds / 60);
		if (minutes < 60) return `${minutes}m`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h`;
		const days = Math.floor(hours / 24);
		if (days < 30) return `${days}d`;
		const months = Math.floor(days / 30);
		if (months < 12) return `${months}mo`;
		return `${Math.floor(months / 12)}y`;
	}

	format_datetime(value) {
		if (!value) return '-';
		const raw = String(value).replace(' ', 'T');
		const date = new Date(raw);
		if (Number.isNaN(date.getTime())) return '-';

		return date.toLocaleString(undefined, {
			year: 'numeric',
			month: 'short',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	is_patient_queue() {
		return ((this.state.queue_meta || {}).doctype || '') === 'Patient';
	}

	update_selected_count() {
		const count = this.selected_queue_rows().length;
		const selectedLabel = this.queue_meta_value('selected_label');
		this.sync_check_all_state();
		const session = this.state.auto_dial || {};
		if (session.running || (session.results || []).length) {
			const total = (session.queue || []).length;
			const done = (session.results || []).length;
			const status = session.running ? __('running') : __('stopped');
			this.page.main.find('[data-role="selected-count"]').text(
				__('{0} {1} selected - Auto dial {2}: {3}/{4}', [count, selectedLabel, status, done, total])
			);
			return;
		}
		this.page.main.find('[data-role="selected-count"]').text(__('{0} {1} selected', [count, selectedLabel]));
	}

	queue_row_key(row) {
		if (!row || !row.name) return '';
		return `${row.doctype || this.queue_meta_value('doctype') || ''}::${row.name}`;
	}

	prune_selected_queue_keys() {
		const available = new Set((this.state.queue || []).map(row => this.queue_row_key(row)).filter(Boolean));
		Array.from(this.state.selected_queue_keys || []).forEach(key => {
			if (!available.has(key)) {
				this.state.selected_queue_keys.delete(key);
			}
		});
	}

	selected_queue_rows() {
		const selected = this.state.selected_queue_keys || new Set();
		return (this.state.queue || []).filter(row => selected.has(this.queue_row_key(row)));
	}

	sync_check_all_state() {
		const rows = this.visible_queue_rows();
		const selected = this.state.selected_queue_keys || new Set();
		const selectedVisible = rows.filter(row => selected.has(this.queue_row_key(row))).length;
		const $checkAll = this.page.main.find('[data-role="check-all"]');
		$checkAll.prop('checked', Boolean(rows.length && selectedVisible === rows.length));
		$checkAll.prop('indeterminate', Boolean(selectedVisible && selectedVisible < rows.length));
	}

	render_auto_toggle() {
		const session = this.state.auto_dial || {};
		const $button = this.page.main.find('[data-role="auto-toggle"]');
		if (session.running) {
			$button.removeClass('btn-primary').addClass('btn-danger')
				.html(`<i class="fa fa-stop"></i> ${__('Stop Auto Dial')}`);
			return;
		}
		$button.removeClass('btn-danger').addClass('btn-primary')
			.html(`<i class="fa fa-play"></i> ${__('Start Auto Dial')}`);
	}

	render_auto_live() {
		const session = this.state.auto_dial || {};
		const events = (session.events || []).slice(-12).reverse();
		const current = session.current || {};
		const currentDetail = `${current.status || __('Starting')}${current.call_log ? ` • ${current.call_log}` : ''}`;
		const currentHtml = current.lead ? `
			<div class="vobiz-auto-event active">
				<strong>${__('Current')}: ${frappe.utils.escape_html(current.lead)}</strong>
				<span>${frappe.utils.escape_html(currentDetail)}</span>
				<span>${frappe.utils.escape_html(current.phone || '')}</span>
			</div>
		` : '';
		this.page.main.find('[data-role="auto-live-state"]').text(session.running ? __('Running') : __('Stopped'));
		this.page.main.find('[data-role="auto-live"]').html(currentHtml + (events.map(event => `
			<div class="vobiz-auto-event ${frappe.utils.escape_html(event.state || '')}">
				<strong>${frappe.utils.escape_html(event.title || '')}</strong>
				<span>${frappe.utils.escape_html(event.detail || '')}</span>
				<span>${frappe.utils.escape_html(event.time || '')}</span>
			</div>
		`).join('') || (!currentHtml ? `<div class="text-muted">${__('Start auto dial to see live call actions here.')}</div>` : '')));
	}

	add_auto_event(title, detail, state) {
		const session = this.state.auto_dial || {};
		session.events = session.events || [];
		session.events.push({
			title,
			detail,
			state: state || '',
			time: frappe.datetime.now_datetime()
		});
		this.state.auto_dial = session;
		this.render_auto_live();
	}

	agent_console_targets(selector) {
		let $targets = this.page.main.find(selector);
		if (this.auto_call_dialog && this.auto_call_dialog.$wrapper) {
			$targets = $targets.add(this.auto_call_dialog.$wrapper.find(selector));
		}
		return $targets;
	}

	show_auto_call_dialog() {
		// Reuse the dialog even while Bootstrap is still opening it.
		if (this.auto_call_dialog) {
			this.render_auto_call_dialog();
			return;
		}
		const dialog = new frappe.ui.Dialog({
			title: __('Real-Time Agent Console'),
			fields: [{
				fieldname: 'details',
				fieldtype: 'HTML',
				options: this.auto_call_dialog_html()
			}]
		});
		this.auto_call_dialog = dialog;
		dialog.$wrapper.addClass('vobiz-auto-call-dialog');
		dialog.get_close_btn().show();
		dialog.$wrapper.on('click', '[data-action="open-reference"]', () => this.open_reference());
		dialog.$wrapper.on('click', '[data-action="cancel-call"]', () => {
			const callLog = ((this.state.auto_dial || {}).current || {}).call_log || ((this.state.active_call || {}).name);
			if (callLog) {
				this.cancel_call_log(callLog);
			}
		});
		dialog.$wrapper.on('hidden.bs.modal', () => {
			if (this.auto_call_dialog === dialog) this.auto_call_dialog = null;
			dialog.$wrapper.remove();
		});
		dialog.show();
		this.render_auto_call_dialog();
	}

	hide_auto_call_dialog() {
		if (!this.auto_call_dialog) return;
		const dialog = this.auto_call_dialog;
		this.auto_call_dialog = null;
		dialog.hide();
	}

	auto_call_dialog_html() {
		return `
			<section class="vobiz-band vobiz-active">
				<div class="vobiz-section-title">
					<h3>${__('Current Call')}</h3>
					<span class="vobiz-pill" data-role="call-status">${__('Idle')}</span>
				</div>
				<div class="vobiz-call-focus">
					<div class="vobiz-call-title" data-role="focus-name">${__('No active call')}</div>
					<div class="text-muted" data-role="focus-meta">${__('Waiting for auto dial call')}</div>
					<div class="vobiz-call-timer" data-role="timer">00:00</div>
					<div class="vobiz-call-controls">
						<button class="btn btn-default btn-sm" data-action="open-reference"><i class="fa fa-external-link"></i></button>
						<button class="btn btn-danger btn-sm" data-action="cancel-call"><i class="fa fa-phone"></i> ${__('End')}</button>
					</div>
					<div class="vobiz-call-assets" data-role="call-assets"></div>
				</div>
			</section>
		`;
	}

	render_auto_call_dialog() {
		if (!this.auto_call_dialog) return;
		this.render_active_call(true);
		const session = this.state.auto_dial || {};
		const current = session.current || {};
		if (current.title || current.lead) {
			this.agent_console_targets('[data-role="focus-name"]').text(current.title || current.lead);
			this.agent_console_targets('[data-role="focus-meta"]').text(`${current.lead || ''} • ${current.phone || __('No phone')}`);
			this.agent_console_targets('[data-role="call-status"]').text(current.status || __('Starting'));
		}
	}

	select_row(index) {
		const row = this.state.queue[index];
		if (!row) return;
		this.state.selected = row;
		frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
			reference_doctype: row.doctype,
			reference_name: row.name,
			lite: 1
		}).then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.show_tab('call_summary');
			this.render_focus(row);
		});
	}

	render_focus(row) {
		this.agent_console_targets('[data-role="focus-name"]').text(row.title || row.name || __('Selected record'));
		this.agent_console_targets('[data-role="focus-meta"]').text(`${row.doctype} • ${row.phone || __('No phone')}`);
	}

	render_active_call(skipDispositionPrompt) {
		const active = this.state.active_call || {};
		const last = active.last_call || {};
		this.render_header_active_call(active);
		this.agent_console_targets('[data-role="call-status"]').text(active.status || last.status || __('Idle'));
		if (active.reference_name) {
			this.agent_console_targets('[data-role="focus-name"]').text(active.reference_title || active.reference_name);
			this.agent_console_targets('[data-role="focus-meta"]').text(`${active.reference_doctype || ''} • ${active.customer_number_display || ''}`);
		} else if (last.status) {
			this.agent_console_targets('[data-role="focus-meta"]').text(__('Last call {0}', [last.status]));
		}
		if (active.name && !this.is_terminal_status(active.status)) {
			this.state.call_started_at = active.started_at ? new Date(active.started_at) : null;
			this.start_timer();
		} else {
			this.state.call_started_at = null;
			this.stop_timer();
			if (!skipDispositionPrompt && last.name && this.is_terminal_status(last.status)) {
				this.clear_tracked_live_call(last.name);
				this.maybe_prompt_workdesk_disposition(last);
			}
		}
		this.render_call_assets(active.name ? active : last);
		this.render_workdesk_live_call();
	}

	render_call_assets(call) {
		const rows = [];
		if (call.recording_status) {
			rows.push(`<div><strong>${__('Recording')}</strong>: ${frappe.utils.escape_html(call.recording_status)}</div>`);
		}
		if (call.recording_download_url || call.recording_url) {
			const recordingUrl = call.recording_download_url || `/api/method/vobiz_click_to_call.api.recording.stream?call_log=${encodeURIComponent(call.name || '')}`;
			rows.push(`<div><a href="${frappe.utils.escape_html(recordingUrl)}" target="_blank" rel="noopener">${__('Open Recording')}</a></div>`);
		}
		if (call.transcript_status) {
			rows.push(`<div><strong>${__('Transcript')}</strong>: ${frappe.utils.escape_html(call.transcript_status)}</div>`);
		}
		if (call.transcript_text) {
			rows.push(`<div class="vobiz-transcript">${frappe.utils.escape_html(call.transcript_text)}</div>`);
		}
		if (call.recording_error || call.transcript_error) {
			rows.push(`<div class="text-muted">${frappe.utils.escape_html(call.recording_error || call.transcript_error)}</div>`);
		}
		this.agent_console_targets('[data-role="call-assets"]').html(rows.join(''));
	}

	start_timer() {
		clearInterval(this.timer);
		const tick = () => {
			if (!this.state.call_started_at) {
				this.agent_console_targets('[data-role="timer"]').text('00:00');
				return;
			}
			const seconds = Math.max(0, Math.floor((Date.now() - this.state.call_started_at.getTime()) / 1000));
			const minutes = Math.floor(seconds / 60);
			this.agent_console_targets('[data-role="timer"]').text(`${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`);
		};
		tick();
		this.timer = setInterval(tick, 1000);
	}

	stop_timer() {
		clearInterval(this.timer);
		this.timer = null;
		this.agent_console_targets('[data-role="timer"]').text('00:00');
	}

	render_dispositions() {
		const context = this.state.lead_disposition_context || {};
		const active = this.state.active_call || {};
		const row = this.state.active_workdesk_row || this.state.selected || {};
		const isPatient = this.is_patient_disposition_reference(active, row);
		this.page.main.find('[data-role="lead-status"]').closest('.form-group, .vobiz-field, .control-input-wrapper').toggle(!isPatient);
		this.page.main.find('[data-role="disposition"]').closest('.form-group, .vobiz-field, .control-input-wrapper').toggle(!isPatient);
		this.page.main.find('[data-role="sr-followup-status"]').closest('.form-group, .vobiz-field, .control-input-wrapper').toggle(isPatient);
		if (isPatient) {
			const currentFollowupStatus = row.sr_followup_status || '';
			this.page.main.find('[data-role="sr-followup-status"]').html([''].concat(this.patient_followup_status_options()).map(value =>
				`<option value="${frappe.utils.escape_html(value)}">${frappe.utils.escape_html(value || __('Select Follow-up Status'))}</option>`
			).join('')).val(currentFollowupStatus);
			return;
		}
		const statusOptions = context.status_options || [];
		const currentStatus = context.status || '';
		const currentDisposition = context.disposition || '';
		const options = [''].concat(this.state.dispositions || []);
		this.page.main.find('[data-role="lead-status"]').html([''].concat(statusOptions).map(value =>
			`<option value="${frappe.utils.escape_html(value)}">${frappe.utils.escape_html(value || __('Select Status'))}</option>`
		).join('')).val(currentStatus);
		this.page.main.find('[data-role="disposition"]').html(options.map(value =>
			`<option value="${frappe.utils.escape_html(value)}">${frappe.utils.escape_html(value || __('Select Lead Disposition'))}</option>`
		).join('')).val(currentDisposition);
	}

	is_patient_disposition_reference(call = {}, row = {}) {
		return (
			(call.reference_doctype || '') === 'Patient'
			|| (row.doctype || '') === 'Patient'
			|| this.is_patient_queue()
		);
	}

	patient_followup_status_options() {
		return this.state.patient_followup_status_options || [];
	}

	render_manual_disposition_visibility() {
		this.page.main.find('[data-role="manual-disposition-section"]').toggle(!this.state.ai_disposition_enabled);
	}

	apply_context_dispositions(context) {
		const leadDisposition = ((context || {}).workdesk || {}).lead_disposition || {};
		const patientFollowupOptions = ((context || {}).workdesk || {}).patient_followup_status_options || [];
		const options = (leadDisposition.options || []).map(row => row.name).filter(Boolean);
		this.state.lead_disposition_context = leadDisposition;
		if (patientFollowupOptions.length) {
			this.state.patient_followup_status_options = patientFollowupOptions;
		}
		this.state.dispositions = options.length ? options : this.state.dispositions;
		this.render_dispositions();
	}

	refresh_lead_disposition_options() {
		const reference = this.active_disposition_reference();
		if (!reference.reference_doctype || !reference.reference_name) return;

		const leadStatus = this.page.main.find('[data-role="lead-status"]').val();
		frappe.call({
			method: 'vobiz_click_to_call.api.disposition.get_lead_disposition_context_api',
			args: {
				reference_doctype: reference.reference_doctype,
				reference_name: reference.reference_name,
				lead_status: leadStatus
			}
		}).then((r) => {
			const context = r.message || {};
			this.state.lead_disposition_context = context;
			this.state.dispositions = (context.options || []).map(row => row.name).filter(Boolean);
			this.render_dispositions();
		});
	}

	active_disposition_reference() {
		const active = this.state.active_call || {};
		const selected = this.state.selected || {};
		const contextReference = (this.state.context || {}).reference || {};
		return {
			reference_doctype: active.reference_doctype || selected.doctype || contextReference.doctype,
			reference_name: active.reference_name || selected.name || contextReference.name
		};
	}

	show_tab(tab) {
		this.page.main.find('[data-tab]').removeClass('active');
		this.page.main.find(`[data-tab="${tab}"]`).addClass('active');
		const context = this.state.context || {};
		if (tab === 'transcript') return this.render_transcript(context.history || []);
		if (tab === 'audio') return this.render_audio(context.history || []);
		if (tab === 'history') return this.render_history(context.history || []);
		this.render_call_summary(context);
	}

	render_call_summary(context) {
		const reference = context.reference || this.state.selected || {};
		const latest = (context.history || [])[0] || {};
		const guidance = context.guidance || {};
		const script = guidance.script || [__('Select a lead to load call guidance.')];
		this.page.main.find('[data-role="tab-panel"]').html(`
			<div class="vobiz-detail-head">
				<div>
					<h3>${frappe.utils.escape_html(reference.title || reference.name || __('Lead Details'))}</h3>
					<div class="text-muted">${frappe.utils.escape_html(reference.doctype || '')} • ${frappe.utils.escape_html(reference.phone || '')}</div>
				</div>
				<button class="btn btn-primary btn-sm" data-action="call-selected"><i class="fa fa-phone"></i> ${__('Start Call')}</button>
			</div>
			<strong>${__('Call Info')}</strong>
			<div class="vobiz-info-list">
				${this.info_row('fa-phone', __('Caller'), reference.phone || __('No phone'))}
				${this.info_row('fa-user', __('Agent'), latest.user || frappe.session.user)}
				${this.info_row('fa-calendar', __('Date'), latest.creation ? frappe.datetime.str_to_user(latest.creation) : __('No previous call'))}
				${this.info_row('fa-clock-o', __('Duration'), latest.duration_label || '00:00')}
			</div>
			<hr>
			<strong>${__('Guidance')}</strong>
			<ul class="vobiz-guidance-list">${script.map(line => `<li>${frappe.utils.escape_html(line)}</li>`).join('')}</ul>
		`);
	}

	info_row(icon, label, value) {
		return `
			<div class="vobiz-info-row">
				<div class="vobiz-info-icon"><i class="fa ${icon}"></i></div>
				<div><div class="text-muted">${frappe.utils.escape_html(label)}</div><strong>${frappe.utils.escape_html(String(value || ''))}</strong></div>
			</div>
		`;
	}

	render_transcript(history) {
		const rows = history.filter(row => row.transcript_text || row.transcript_status || row.ai_summary);
		this.page.main.find('[data-role="tab-panel"]').html(rows.map(row => `
			<div class="vobiz-audio-card">
				<div class="vobiz-detail-head">
					<div><strong>${frappe.utils.escape_html(row.name)}</strong><div class="text-muted">${frappe.datetime.str_to_user(row.creation)} • ${frappe.utils.escape_html(row.status || '')}</div></div>
					<a class="btn btn-xs btn-default" href="/app/vobiz-call-log/${frappe.utils.escape_html(row.name)}">${__('Open')}</a>
				</div>
				${row.ai_summary ? `<div><strong>${__('Summary')}</strong><div>${frappe.utils.escape_html(row.ai_summary)}</div></div>` : ''}
				${row.transcript_text ? `<div class="vobiz-transcript">${frappe.utils.escape_html(row.transcript_text)}</div>` : `<div class="text-muted">${frappe.utils.escape_html(row.transcript_status || __('No transcript yet'))}</div>`}
			</div>
		`).join('') || `<div class="text-muted">${__('No transcript available for this lead.')}</div>`);
	}

	render_audio(history) {
		const rows = history.filter(row => row.recording_available || row.recording_download_url || row.recording_url || row.recording_status);
		this.page.main.find('[data-role="tab-panel"]').html(`
			<div class="vobiz-audio-list">
				${rows.map(row => `
					<div class="vobiz-audio-card">
						<div><strong>${frappe.utils.escape_html(row.name)}</strong></div>
						<div class="text-muted">${frappe.datetime.str_to_user(row.creation)} • ${frappe.utils.escape_html(row.recording_status || row.status || '')} • ${frappe.utils.escape_html(row.duration_label || '')}</div>
						${this.audio_player_html(row) || `<div class="text-muted">${__('No audio file yet')}</div>`}
						${row.recording_download_url ? `<a href="${frappe.utils.escape_html(row.recording_download_url)}" target="_blank" rel="noopener">${__('Open Recording')}</a>` : ''}
					</div>
				`).join('') || `<div class="text-muted">${__('No recording available for this lead.')}</div>`}
			</div>
		`);
	}

	render_history(history) {
		this.page.main.find('[data-role="tab-panel"]').html(history.map(row => `
			<div class="vobiz-history-row">
				<div>${frappe.datetime.str_to_user(row.creation)}</div>
				<div>${frappe.utils.escape_html(row.provider_label || '')} ${frappe.utils.escape_html(row.status || '')}</div>
				<div>${frappe.utils.escape_html(row.disposition || row.ai_next_action || row.ai_summary || '')}</div>
			</div>
		`).join('') || `<div class="text-muted">${__('No previous interactions')}</div>`);
	}

	render_insights(history) {
		const total = history.length;
		const connected = history.filter(row => ['Connected', 'Completed'].includes(row.status)).length;
		const missed = history.filter(row => ['Failed', 'Busy', 'No Answer', 'Cancelled'].includes(row.status)).length;
		this.page.main.find('[data-role="tab-panel"]').html(`
			<div class="vobiz-stats" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
				<div class="vobiz-stat"><span>${__('Previous Calls')}</span><strong>${total}</strong></div>
				<div class="vobiz-stat"><span>${__('Connected')}</span><strong>${connected}</strong></div>
				<div class="vobiz-stat"><span>${__('Missed')}</span><strong>${missed}</strong></div>
			</div>
		`);
	}


    async load_encounter_views() {
        const requestId = this.encounter_views_request_id = (this.encounter_views_request_id || 0) + 1;
        try {
            const response = await frappe.call({method: 'vobiz_click_to_call.api.encounter_queue.get_available_views'});
            if (this.encounter_views_request_id !== requestId) return;
            this.apply_available_views(response.message || {});
        } catch (error) {
            if (this.encounter_views_request_id !== requestId) return;
            this.apply_available_views({});
            this.page.main.find('[data-role="no-queues"]').text(__('Unable to check queue access. Refresh to retry.'));
        }
    }

    apply_available_views(views) {
        this.available_views = views;
        const main = this.page.main;
        const allowed = ['queue', 'encounters', 'ndr'].filter(view => Boolean(views[view]));
        for (const view of ['queue', 'encounters', 'ndr']) {
            main.find('[data-console-view="' + view + '"]').toggleClass('hidden', !views[view]);
        }
        main.find('[data-role="no-queues"]').toggleClass('hidden', allowed.length > 0)
            .text(__('No queues assigned. Contact your administrator.'));
        if (!allowed.length) {
            this.encounter_request_id = (this.encounter_request_id || 0) + 1;
            this.state.console_view = null;
            this.state.queue = [];
            this.state.encounters = [];
            main.find('.vobiz-layout, .vobiz-dialer-control, [data-role="encounter-panel"]').addClass('hidden');
            return;
        }
        this.switch_console_view(views[this.state.console_view] ? this.state.console_view : allowed[0]);
    }

    open_ndr_filters() {
        if (this.state.console_view !== 'ndr' || this.ndr_filter_opening) return;
        if (!frappe.ui.FilterGroup) return;
        const $button = this.page.main.find('[data-action="ndr-filters"]');
        this.ndr_filter_opening = true;
        frappe.model.with_doctype('Patient Encounter', () => {
            this.ndr_filter_opening = false;
            if (this.state.console_view !== 'ndr') return;
            if (!this.ndr_filter_group) {
                const group = new frappe.ui.FilterGroup({
                    doctype: 'Patient Encounter',
                    parent_doctype: 'Patient Encounter',
                    filter_button: $button,
                    on_change: () => {
                        if (this.ndr_quick_filter_busy) return;
                        const filters = group.get_filters();
                        if (JSON.stringify(filters) === JSON.stringify(this.state.ndr_filters || [])) return;
                        this.state.ndr_filters = filters;
                        group.update_filter_button();
                        this.state.encounter_page = 1;
                        if (this.state.console_view === 'ndr') this.load_encounters();
                    }
                });
                this.ndr_filter_group = group;
                // Match Patient Queue's empty state instead of an automatic ID condition.
                $button.on('shown.bs.popover', () => {
                    if (!(this.state.ndr_filters || []).length) {
                        group.clear_filters();
                        group.toggle_empty_filters(true);
                        group.update_filter_button();
                    }
                });
                // The delegated console handler owns toggling, as in Patient Queue.
                $button.off('click');
            }
            $button.popover('toggle');
        });
    }

    switch_console_view(view) {
        if (!['queue', 'encounters', 'ndr'].includes(view) || !this.available_views?.[view]) return;
        const main = this.page.main;
        if (view !== 'ndr' && this.ndr_filter_group) this.ndr_filter_group.hide_popover();
        if (view === 'ndr' && this.state.filter_group) this.state.filter_group.hide_popover();
        const previous = this.state.console_view;
        this.encounter_view_state = this.encounter_view_state || {};
        if (previous === 'encounters' || previous === 'ndr') {
            this.encounter_view_state[previous] = {
                page: this.state.encounter_page,
                search: main.find('[data-role="encounter-search"]').val() || '',
                sort_by: this.state.encounter_sort_by || '',
                sort_order: this.state.encounter_sort_order || 'asc'
            };
        }
        clearTimeout(this.encounter_search_timer);
        this.encounter_request_id = (this.encounter_request_id || 0) + 1;
        this.state.console_view = view;
        const list = view !== 'queue';
        main.find('[data-role="ndr-filter-selector"], [data-role="ndr-sort-wrapper"]').toggleClass('hidden', view !== 'ndr');
        main.find('[data-console-view]').removeClass('active');
        main.find('[data-console-view="' + view + '"]').addClass('active');
        main.find('[data-role="encounter-panel"]').toggleClass('hidden', !list);
        main.find('.vobiz-layout, .vobiz-dialer-control').toggleClass('hidden', list);
        if (!list) { this.load(); return; }
        const saved = this.encounter_view_state[view] || {};
        this.state.encounter_page = saved.page || 1;
        this.state.encounter_sort_by = saved.sort_by || '';
        this.state.encounter_sort_order = saved.sort_order || 'asc';
        if (view === 'ndr') {
            this.state.encounter_sort_by = saved.sort_by || 'creation';
            this.state.encounter_sort_order = saved.sort_by ? (saved.sort_order || 'asc') : 'desc';
            main.find('[data-role="ndr-sort"]').val(this.state.encounter_sort_by + '_' + this.state.encounter_sort_order);
        }
        this.state.encounters = [];
        this.state.encounter_columns = [];
        this.state.encounter_has_more = false;
        main.find('[data-role="encounter-search"]').val(saved.search || '');
        main.find('[data-role="encounter-title"]').text(view === 'ndr' ? __('NDR') : __('Patient Encounter List'));
        return this.load_encounters();
    }

    async load_encounters() {
        const requestId = this.encounter_request_id = (this.encounter_request_id || 0) + 1;
        const table = this.page.main.find('[data-role="encounter-table"]');
        table.find('thead').empty();
        table.find('tbody').html('<tr><td>' + __('Loading...') + '</td></tr>');
        this.page.main.find('[data-action="encounter-prev"], [data-action="encounter-next"]').prop('disabled', true);
        try {
            const result = await frappe.call({
                method: 'vobiz_click_to_call.api.encounter_queue.get_queue',
                args: {
                    limit: 25, limit_start: (this.state.encounter_page - 1) * 25,
                    search: this.page.main.find('[data-role="encounter-search"]').val() || '',
                    view: this.state.console_view === 'ndr' ? 'ndr' : 'encounters',
                    user_filters: JSON.stringify(this.state.console_view === 'ndr' ? (this.state.ndr_filters || []) : []),
                    sort_by: this.state.encounter_sort_by || '',
                    sort_order: this.state.encounter_sort_order || 'asc'
                }
            });
            if (this.encounter_request_id !== requestId) return;
            const data = result.message || {};
            this.state.encounters = data.rows || [];
            this.state.encounter_columns = data.columns || [];
            this.state.encounter_has_more = Boolean(data.has_more);
            this.render_encounters();
        } catch (error) {
            if (this.encounter_request_id !== requestId) return;
            this.state.encounters = [];
            this.state.encounter_has_more = false;
            table.find('tbody').html('<tr><td>' + __('Unable to load encounters. Check queue settings and your access, then refresh.') + '</td></tr>');
        }
    }


    render_encounter_cell(row, column, index) {
        const escape = frappe.utils.escape_html;
        const value = String(row[column.fieldname] == null ? '' : row[column.fieldname]);
        if (this.state.console_view !== 'ndr') return escape(value);
        if (!value.trim()) return '—';
        if (column.fieldname === 'pe_shipkia_awb_number') {
            const url = 'https://shipkia.com/tracking_result.html?tracking_id=' + encodeURIComponent(value.trim());
            return '<a href="' + escape(url) + '" target="_blank" rel="noopener noreferrer" title="' +
                escape(__('Track shipment in new tab')) + '">' + escape(value) +
                ' <i class="fa fa-external-link" aria-hidden="true"></i></a>';
        }
        if (['pe_shipkia_stage', 'pe_shipkia_status', 'ndr_tag'].includes(column.fieldname)) {
            return '<button class="btn btn-link btn-xs" data-ndr-value-filter="' + column.fieldname +
                '" data-row-index="' + index + '" title="' + escape(__('Filter by this value')) + '">' +
                escape(value) + '</button>';
        }
        return escape(value);
    }

    async apply_ndr_value_filter(field, index) {
        if (this.state.console_view !== 'ndr' || this.ndr_quick_filter_busy ||
            !['pe_shipkia_stage', 'pe_shipkia_status', 'ndr_tag'].includes(field)) return;
        const row = this.state.encounters[index];
        if (!row || !String(row[field] || '').trim()) return;
        const value = String(row[field]);
        const apply = async () => {
            const group = this.ndr_filter_group;
            this.ndr_quick_filter_busy = true;
            try {
                const filters = (this.state.ndr_filters || []).filter(f => !(f[0] === 'Patient Encounter' && f[1] === field));
                filters.push(['Patient Encounter', field, '=', value]);
                group.clear_filters();
                await group.add_filters(filters);
                this.state.ndr_filters = group.get_filters();
                group.update_filter_button();
                group.hide_popover();
                this.state.encounter_page = 1;
                if (this.state.console_view === 'ndr') this.load_encounters();
            } finally {
                this.ndr_quick_filter_busy = false;
            }
        };
        if (this.ndr_filter_group && this.ndr_filter_group.wrapper) {
            await apply();
        } else {
            // Initialize native controls before adding filter tuples.
            const button = this.page.main.find('[data-action="ndr-filters"]');
            button.one('shown.bs.popover', () => setTimeout(() => apply(), 0));
            this.open_ndr_filters();
        }
    }

    render_encounters() {
        const escape = frappe.utils.escape_html;
        const columns = this.state.encounter_columns;
        const table = this.page.main.find('[data-role="encounter-table"]');
        table.find('thead').html('<tr>' + columns.map(c =>
            '<th>' + escape(__(c.label)) + '</th>'
        ).join('') + '<th>' + __('Action') + '</th></tr>');
        table.find('tbody').html(this.state.encounters.map((row, index) => {
            const loading = this.state.encounter_detail_loading === row.name && this.state.encounter_detail_request_id === this.encounter_request_id;
            return '<tr data-index="' + index + '">' + columns.map(c =>
                '<td>' + this.render_encounter_cell(row, c, index) + '</td>'
            ).join('') + '<td><button class="btn btn-xs btn-primary" data-action="call-row" ' +
                (loading ? 'disabled' : '') + '><i class="fa fa-phone"></i> ' +
                (loading ? __('Loading') : __('Details')) + '</button>' +
                (this.state.console_view === 'ndr' && columns.some(c => c.fieldname === 'ndr_tag')
                    ? ' <button class="btn btn-xs btn-default" data-action="ndr-history" data-row-index="' + index + '">' + __('History') + '</button>' : '') +
                '</td></tr>';
        }).join('') || '<tr><td colspan="' + (columns.length + 1) + '">' + __('No matching patient encounters') + '</td></tr>');
        this.page.main.find('[data-role="encounter-page-label"]').text(__('Page {0}', [this.state.encounter_page]));
        this.page.main.find('[data-action="encounter-prev"]').prop('disabled', this.state.encounter_page <= 1);
        this.page.main.find('[data-action="encounter-next"]').prop('disabled', !this.state.encounter_has_more);
    }

    async call_encounter_row(index) {
        const encounter = this.state.encounters[index];
        if (!encounter || this.state.encounter_detail_loading || this.state.detail_loading_key) return;
        const view = this.state.console_view === 'ndr' ? 'ndr' : 'encounters';
        const requestId = this.encounter_request_id;
        this.state.encounter_detail_request_id = requestId;
        this.state.encounter_detail_loading = encounter.name;
        this.render_encounters();
        try {
            const result = await frappe.call({
                method: 'vobiz_click_to_call.api.encounter_queue.get_encounter_context',
                args: { encounter: encounter.name, view, user_filters: JSON.stringify(view === 'ndr' ? (this.state.ndr_filters || []) : []) }
            });
            const context = result.message || {};
            if (this.encounter_request_id !== requestId) return;
            const row = Object.assign({}, context.reference, {doctype: 'Patient', encounter_name: encounter.name, ndr_encounter: view === 'ndr' ? encounter.name : null});
            this.state.context = context;
            this.apply_context_dispositions(context);
            this.open_detail_dialog(row, context);
        } finally {
            this.state.encounter_detail_loading = null;
            if (this.encounter_request_id === requestId) this.render_encounters();
        }
    }

	call_row(index) {
		const row = this.state.queue[index];
		if (!row) return;
		if (this.state.detail_loading_key) return;
		this.mark_missed_call_seen(row);
		this.set_detail_loading(row, true);
		const request = frappe.call({
			method: 'vobiz_click_to_call.api.console.get_reference_context',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				lite: 1
			}
		});
		request.then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.open_detail_dialog(row, r.message || {});
		});
		request.always(() => this.set_detail_loading(row, false));
	}

	handle_call_disconnected(payload = {}) {
		const active = this.state.active_call || {};
		if (!payload.name || active.name !== payload.name || !this.is_terminal_status(payload.status)) return;
		const call = Object.assign({}, active, payload);
		this.state.active_call = { last_call: call };
		this.render_active_call();
	}

	render_header_active_call(active = {}) {
		const isActive = Boolean(active.name && !this.is_terminal_status(active.status));
		const $control = this.page.main.find('[data-role="head-active-call"]');
		$control.toggleClass('hidden', !isActive);
		if (!isActive) return;

		const customer = active.reference_title || active.reference_name || active.customer_number_display || __('Customer');
		const status = active.status || __('Active Call');
		$control.find('[data-role="head-call-status"]').text(status);
		$control.find('[data-role="head-call-customer"]').text(customer).attr('title', customer);
		$control.find('[data-action="end-active-call"]').prop('disabled', Boolean(this.state.ending_active_call));
	}

	end_header_active_call() {
		const active = this.state.active_call || {};
		if (!active.name || this.state.ending_active_call) return;
		frappe.confirm(__('End the active call with {0}?', [active.reference_title || active.reference_name || __('this customer')]), () => {
			this.state.ending_active_call = true;
			this.render_header_active_call(active);
			Promise.resolve(this.cancel_call_log(active.name)).finally(() => {
				this.state.ending_active_call = false;
				this.render_header_active_call(this.state.active_call || {});
			});
		});
	}

	open_missed_calls(index) {
		const row = this.state.queue[index];
		if (!row || !parseInt(row.missed_call_count || 0, 10)) return;
		this.mark_missed_call_seen(row);
		this.render_queue();
		const dialog = new frappe.ui.Dialog({
			title: __('Missed Calls'),
			size: 'large',
			fields: [{ fieldname: 'missed_calls', fieldtype: 'HTML' }]
		});
		dialog.show();
		dialog.get_field('missed_calls').$wrapper.html(`<div class="text-muted">${__('Loading missed calls...')}</div>`);
		frappe.call('vobiz_click_to_call.api.console.get_reference_missed_calls', {
			reference_doctype: row.doctype,
			reference_name: row.name,
			limit: 50
		}).then((r) => {
			const data = r.message || {};
			dialog.get_field('missed_calls').$wrapper.html(this.missed_call_list_html(data.calls || []));
		}).catch(() => {
			dialog.get_field('missed_calls').$wrapper.html(`<div class="text-danger">${__('Unable to load missed calls.')}</div>`);
		});
	}

	missed_call_list_html(calls) {
		if (!calls.length) {
			return `<div class="text-muted">${__('No missed calls found.')}</div>`;
		}
		return `
			<div class="vobiz-missed-list">
				${calls.map(call => this.missed_call_row_html(call)).join('')}
			</div>
		`;
	}

	missed_call_row_html(call) {
		const when = call.start_time || call.creation || call.modified || '';
		const reason = call.hangup_cause || call.call_status || call.dial_status || call.error_message || '';
		return `
			<div class="vobiz-missed-row">
				<div class="vobiz-missed-row-head">
					<strong>${frappe.utils.escape_html(call.status || __('Missed'))}</strong>
					<a class="btn btn-xs btn-default" href="/app/vobiz-call-log/${frappe.utils.escape_html(call.name || '')}">${__('Open')}</a>
				</div>
				<div class="vobiz-missed-row-grid">
					<div><span>${__('Time')}</span>${frappe.utils.escape_html(when ? this.format_datetime(when) : '-')}</div>
					<div><span>${__('Customer')}</span>${frappe.utils.escape_html(call.customer_number || '-')}</div>
					<div><span>${__('Agent')}</span>${frappe.utils.escape_html(call.user || call.user_mobile || call.agent_number || '-')}</div>
					<div><span>${__('DID')}</span>${frappe.utils.escape_html(call.did_number || '-')}</div>
					<div><span>${__('Duration')}</span>${frappe.utils.escape_html(call.duration_label || '0s')}</div>
					<div><span>${__('Reason')}</span>${frappe.utils.escape_html(reason || '-')}</div>
				</div>
			</div>
		`;
	}

	open_queue_whatsapp(index) {
		const row = this.state.queue[index];
		if (!row || !row.whatsapp_conversation) return;
		if (this.state.detail_loading_key) return;
		this.set_detail_loading(row, true);
		const request = frappe.call({
			method: 'vobiz_click_to_call.api.console.get_reference_context',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				lite: 1
			}
		});
		request.then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.open_detail_dialog(row, r.message || {}, 'whatsapp');
		});
		request.always(() => this.set_detail_loading(row, false));
	}

	detail_key(row) {
		return row && row.doctype && row.name ? `${row.doctype}::${row.name}` : '';
	}

	set_detail_loading(row, loading) {
		const key = this.detail_key(row);
		if (!key) return;
		if (loading) {
			this.state.detail_loading_key = key;
		} else if (this.state.detail_loading_key === key) {
			this.state.detail_loading_key = null;
		}
		this.render_queue();
	}

	open_detail_dialog(row, context, initial_tab) {
		// Keep the workdesk selection separate from the queue's default number.
		row = Object.assign({}, row);
		row.call_phone_choices = context.phone_choices || [];
		this.select_workdesk_phone(row, row.call_phone_choices.findIndex(choice => choice.fieldname === row.phone_field));
		context.workdesk = context.workdesk || {};
		context.loaded_workdesk_tabs = context.loaded_workdesk_tabs || { summary: true };
		this.state.navigating_from_workdesk = false;
		this.state.active_workdesk_key = row && row.doctype && row.name ? `${row.doctype}::${row.name}` : null;
		this.state.active_workdesk_row = row;
		const dialog = new frappe.ui.Dialog({
			title: __('Agent Workdesk'),
			size: 'extra-large',
			static: true,
			fields: [{ fieldname: 'details', fieldtype: 'HTML' }],
			primary_action_label: __('Start Call'),
			primary_action: () => this.handle_workdesk_primary_action(row)
		});
		this.state.active_workdesk_dialog = dialog;
		dialog.$wrapper.addClass('vobiz-workdesk-modal');
		dialog.get_close_btn().show();
		dialog.$wrapper.on('shown.bs.modal', () => {
			if (this.state.active_workdesk_dialog !== dialog) return;
			const view = this.active_whatsapp_view();
			if (!view) return;
			// A fast chat response can render before Bootstrap attaches the modal.
			// Start live updates once its backdrop transition has completed.
			this.schedule_whatsapp_sync(0);
		});
		dialog.$wrapper.on('hidden.bs.modal', () => {
			this.close_whatsapp_media_viewer();
			dialog.$wrapper.find('[data-wa-playback]').each((_, media) => { media.pause(); media.removeAttribute('src'); media.load(); });
			this.state.active_workdesk_key = null;
			this.state.active_workdesk_body = null;
			this.state.active_workdesk_row = null;
			this.state.active_workdesk_dialog = null;
			if (!this.state.navigating_from_workdesk) {
				this.clear_workdesk_return_state();
			}
		});
		dialog.show();
		const $body = dialog.get_field('details').$wrapper;
		$body.attr('data-wa-reference', '1').data('whatsapp-reference', {
			reference_doctype: row.doctype,
			reference_name: row.name
		});
		this.state.active_workdesk_body = $body;
		const render = (tab) => {
			this.stop_whatsapp_sync();
			$body.find('[data-detail-tab]').removeClass('active');
			$body.find(`[data-detail-tab="${tab}"]`).addClass('active');
			const workdesk = context.workdesk || {};
			if (tab === 'encounters') {
				$body.find('[data-detail-panel]').html(this.workdesk_encounters_html(workdesk));
			} else if (tab === 'clinical-history') {
				$body.find('[data-detail-panel]').html(this.workdesk_clinical_history_html(workdesk));
			} else if (tab === 'reports') {
				$body.find('[data-detail-panel]').html(this.workdesk_reports_html(workdesk));
			} else if (tab === 'vobiz') {
				$body.find('[data-detail-panel]').html(this.workdesk_vobiz_html(workdesk, context.history || []));
			} else if (tab === 'whatsapp') {
				$body.find('[data-detail-panel]').html(this.workdesk_whatsapp_html(workdesk));
				setTimeout(() => this.scroll_whatsapp_to_bottom($body), 50);
				this.schedule_whatsapp_sync(0);
			} else {
				$body.find('[data-detail-panel]').html(this.workdesk_lead_html(row, context));
				$(document).trigger('vobiz-workdesk', [this, row, $body]);
				this.render_workdesk_live_call();
			}
		};
		$body.html(`
			<div class="vobiz-detail-dialog">
				<div class="vobiz-tabs">
					<button class="active" data-detail-tab="summary">${frappe.utils.escape_html(row.doctype || this.queue_meta_value('summary_tab_label'))}</button>
					<button data-detail-tab="encounters">${__('Encounters')}</button>
					<button data-detail-tab="clinical-history">${__('Patient Clinical History')}</button>
					<button data-detail-tab="reports">${__('Reports')}</button>
					<button data-detail-tab="vobiz">${__('Vobiz Summary')}</button>
					<button data-detail-tab="whatsapp">${__('WhatsApp')}</button>
				</div>
				<div data-detail-panel></div>
			</div>
		`);
		$body.on('click', '[data-detail-tab]', (e) => {
			const tab = $(e.currentTarget).data('detail-tab');
			this.load_workdesk_tab(row, context, tab, $body, render);
		});
		$body.on('click', '[data-workdesk-action]', (e) => this.handle_workdesk_action($(e.currentTarget).data('workdesk-action'), row, context, $body));
		$body.on('change', '[data-workdesk-phone]', (e) => {
			const call = this.matching_active_call(row);
			if (call && !this.is_terminal_status(call.status)) return;
			this.select_workdesk_phone(row, Number($(e.currentTarget).val()));
			$(document).trigger('vobiz-workdesk', [this, row, $body]);
			$body.find('[data-workdesk-customer-number]').text(row.phone || __('No phone'));
		});
		$body.on('change', '[data-workdesk-status]', (e) => this.save_workdesk_status(row, context, $(e.currentTarget)));
		// Scroll does not bubble; capture it for dynamically rendered chat lists.
		$body.get(0).addEventListener('scroll', (e) => {
			const el = e.target;
			if (!el.matches('[data-wa-chat-list]')) return;
			if (el.scrollTop <= 80) {
				this.load_more_whatsapp_messages($(el));
			}
			const view = this.active_whatsapp_view();
			if (view && view.element === el) this.mark_visible_whatsapp_read(view);
		}, true);
		$body.on('click', '[data-wa-loader]', (e) => this.load_more_whatsapp_messages($(e.currentTarget).closest('[data-wa-chat-list]')));
		$body.on('click', '[data-wa-send]', () => this.send_workdesk_whatsapp($body));
		$body.on('click', '[data-wa-image-view]', (event) => { event.preventDefault(); this.open_whatsapp_media_viewer($body, event.currentTarget); });
		$body.on('click', '[data-wa-media-download]', (event) => this.prepare_whatsapp_media_download($body, event));
		$body.on('click', '[data-wa-template]', () => this.open_workdesk_template_dialog($body));
		$body.on('click', '[data-wa-attach]', (e) => {
			e.stopPropagation();
			$body.find('[data-wa-emoji-menu]').removeClass('show');
			$(e.currentTarget).siblings('[data-wa-attach-menu]').toggleClass('show');
		});
		$body.on('click', '[data-wa-attach-action]', (e) => {
			e.stopPropagation();
			$body.find('[data-wa-attach-menu]').removeClass('show');
			this.open_workdesk_attachment_dialog($body, $(e.currentTarget).data('wa-attach-action'));
		});
		$body.on('click', '[data-wa-emoji]', (e) => {
			e.stopPropagation();
			$body.find('[data-wa-attach-menu]').removeClass('show');
			$(e.currentTarget).siblings('[data-wa-emoji-menu]').toggleClass('show');
		});
		$body.on('click', '[data-wa-emoji-value]', (e) => {
			e.stopPropagation();
			this.insert_workdesk_emoji($body, $(e.currentTarget).data('wa-emoji-value'));
			$body.find('[data-wa-emoji-menu]').removeClass('show');
		});
		$body.on('keydown', '[data-wa-reply]', (e) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				this.send_workdesk_whatsapp($body);
			}
		});
		$body.on('click', () => {
			$body.find('[data-wa-attach-menu], [data-wa-emoji-menu]').removeClass('show');
		});
		$body.on('click', '[data-open-doc]', (e) => {
			const $btn = $(e.currentTarget);
			this.remember_workdesk_return(row);
			frappe.set_route('Form', $btn.data('doctype'), $btn.data('name'));
		});
		this.load_workdesk_tab(row, context, initial_tab || 'summary', $body, render);
		this.update_workdesk_primary_action(row);
	}

	handle_workdesk_primary_action(row) {
		const call = this.matching_active_call(row);
		if (call && call.name && !this.is_terminal_status(call.status)) {
			return this.cancel_call_log(call.name, row);
		}
		this.state.selected = row;
		return this.start_call_for_row(row, row.selected_phone_choice || null);
	}

	select_workdesk_phone(row, index) {
		const choices = row.call_phone_choices || [];
		const choice = choices[index] || choices[0];
		if (!choice) return;
		row.selected_phone_choice = choice;
		row.phone_field = choice.fieldname;
		row.phone = choice.number;
		row.phone_masked = Boolean(choice.number_masked);
	}

	workdesk_phone_selector_html(row) {
		const choices = row.call_phone_choices || [];
		if (!choices.length) return '';
		return `<label class="vobiz-workdesk-phone-label">${__('Number to call')}
			<select class="form-control input-sm" data-workdesk-phone>
				${choices.map((choice, index) => `<option value="${index}" ${choice === row.selected_phone_choice ? 'selected' : ''}>${frappe.utils.escape_html(choice.label)}: ${frappe.utils.escape_html(choice.number)}</option>`).join('')}
			</select>
		</label>`;
	}

	update_workdesk_primary_action(row) {
		const dialog = this.state.active_workdesk_dialog;
		if (!dialog || !row) return;

		const call = this.matching_active_call(row);
		const isActive = Boolean(call && call.name && !this.is_terminal_status(call.status));
		const $buttons = dialog.get_primary_btn().add(dialog.$wrapper.find('.btn-modal-primary'));
		$buttons
			.toggle(!this.state.external_calls_only || isActive)
			.toggleClass('btn-primary', !isActive)
			.toggleClass('btn-danger', isActive)
			.prop('disabled', false)
			.html(isActive
				? `<i class="fa fa-phone"></i> ${__('Stop Call')}`
				: `<i class="fa fa-phone"></i> ${__('Start Call')}`);
		this.update_workdesk_header_call_action(row, call);
	}

	update_workdesk_header_call_action(row, call) {
		const $body = this.state.active_workdesk_body;
		if (!$body || !$body.length || !row) return;
		const isActive = Boolean(call && call.name && !this.is_terminal_status(call.status));
		$body.find('[data-workdesk-phone]').prop('disabled', isActive);
		$body.find('[data-workdesk-action="call"]')
			.toggle(!this.state.external_calls_only || isActive)
			.toggleClass('btn-primary', !isActive)
			.toggleClass('btn-success', !isActive)
			.toggleClass('btn-danger', isActive)
			.attr('data-call-log', isActive ? call.name : '')
			.html(isActive
				? `<i class="fa fa-phone"></i> ${__('Stop Call')}`
				: `<i class="fa fa-phone"></i> ${__('Start Call')}`);
	}

	load_workdesk_tab(row, context, tab, $body, render) {
		const deferredTabs = ['encounters', 'clinical-history', 'reports', 'vobiz', 'whatsapp'];
		context.loaded_workdesk_tabs = context.loaded_workdesk_tabs || { summary: true };
		if (!deferredTabs.includes(tab) || context.loaded_workdesk_tabs[tab]) {
			render(tab);
			return;
		}

		$body.find('[data-detail-tab]').removeClass('active');
		$body.find(`[data-detail-tab="${tab}"]`).addClass('active');
		$body.find('[data-detail-panel]').html(`
			<div class="vobiz-workdesk-card">
				<div class="vobiz-empty">${__('Loading details...')}</div>
			</div>
		`);
		frappe.call({
			method: 'vobiz_click_to_call.api.console.get_workdesk_tab',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				tab
			}
		}).then((r) => {
			const data = r.message || {};
			context.workdesk = Object.assign(context.workdesk || {}, data);
			if (data.history) {
				context.history = data.history;
			}
			context.loaded_workdesk_tabs[tab] = true;
			render(tab);
		});
	}

	workdesk_lead_html(row, context) {
		const workdesk = context.workdesk || {};
		const fields = ((workdesk.lead || {}).fields || []);
		return `
			<div class="vobiz-workdesk">
				${this.workdesk_header_html(row, context)}
				<div class="vobiz-workdesk-grid">
					<div class="vobiz-workdesk-card">
						<h4>${frappe.utils.escape_html(this.queue_meta_value('data_label'))}</h4>
						<div class="vobiz-field-grid">
								${fields.map(field => this.workdesk_field_html(field.label, field.value, field.fieldtype, field, row)).join('') || `<div class="vobiz-empty">${__('No fields found for this record.')}</div>`}
						</div>
					</div>
					${this.workdesk_lead_disposition_html(row, workdesk)}
					<div class="vobiz-workdesk-card">
						<h4>${__('Guidance')}</h4>
						<div data-workdesk-live-call>${this.workdesk_live_call_html(row)}</div>
						<ul class="vobiz-guidance-list">${((context.guidance || {}).script || []).map(line => `<li>${frappe.utils.escape_html(line)}</li>`).join('')}</ul>
					</div>
					<div class="vobiz-workdesk-card vobiz-workdesk-wide">
						<h4>${__('Notes')}</h4>
						<textarea class="form-control" rows="4" data-workdesk-note placeholder="${__('Write call notes')}" data-reference-doctype="${frappe.utils.escape_html(row.doctype || '')}" data-reference-name="${frappe.utils.escape_html(row.name || '')}"></textarea>
						<div class="vobiz-workdesk-actions">
							<button class="btn btn-primary btn-sm" data-workdesk-action="save-note"><i class="fa fa-sticky-note-o"></i> ${__('Save Note')}</button>
						</div>
					</div>
				</div>
			</div>
		`;
	}

	workdesk_lead_disposition_html(row, workdesk) {
		if (!row || row.doctype !== 'CRM Lead') {
			return '';
		}
		const leadDisposition = workdesk.lead_disposition || {};
		const options = leadDisposition.options || [];
		if (!leadDisposition.name && !leadDisposition.status && !options.length) {
			return '';
		}
		return `
			<div class="vobiz-workdesk-card">
				<h4>${__('Lead Disposition')}</h4>
				<div class="vobiz-field-grid">
					${this.workdesk_field_html(__('CRM Status'), leadDisposition.status || '-')}
					${this.workdesk_field_html(__('Lead Disposition'), leadDisposition.disposition || '-')}
				</div>
				<hr>
				<div class="vobiz-related-meta">${__('Available for this lead')}</div>
				<div class="vobiz-info-list">
					${options.slice(0, 8).map(row => `
						<div class="vobiz-related-row">
							<div>
								<div class="vobiz-related-title">${frappe.utils.escape_html(row.name || '')}</div>
								<div class="vobiz-related-meta">${frappe.utils.escape_html(row.status || __('Any CRM Status'))}</div>
							</div>
						</div>
					`).join('') || `<div class="vobiz-empty">${__('No active SR Lead Disposition found for this status.')}</div>`}
				</div>
			</div>
		`;
	}

	render_workdesk_live_call() {
		const $body = this.state.active_workdesk_body;
		const row = this.state.active_workdesk_row;
		if (!$body || !$body.length || !row) return;
		$body.find('[data-workdesk-live-call]').html(this.workdesk_live_call_html(row));
		this.update_workdesk_primary_action(row);
	}

	workdesk_live_call_html(row) {
		const call = this.matching_active_call(row);
		if (!call || !call.name) {
			return `
				<div class="vobiz-live-call">
					<div class="vobiz-live-call-head">
						<strong>${__('Live Call')}</strong>
						<span class="vobiz-live-pill">${__('Idle')}</span>
					</div>
					<div class="vobiz-live-meta">${__('Start a call to see agent and customer live events here.')}</div>
				</div>
			`;
		}

		const steps = this.live_call_steps(call);
		const details = [
			call.dial_status ? __('Dial: {0}', [call.dial_status]) : '',
			call.hangup_cause ? __('Hangup: {0}', [call.hangup_cause]) : '',
			call.error_message ? call.error_message : ''
		].filter(Boolean).join(' · ');

		return `
			<div class="vobiz-live-call">
				<div class="vobiz-live-call-head">
					<strong>${__('Live Call')}</strong>
					<span class="vobiz-live-pill">${frappe.utils.escape_html(call.status || __('Active'))}</span>
				</div>
				<div class="vobiz-live-steps">
					${steps.map(step => `
						<div class="vobiz-live-step ${frappe.utils.escape_html(step.state)}">
							<span class="vobiz-live-dot"></span>
							<div>
								<div class="vobiz-live-title">${frappe.utils.escape_html(step.title)}</div>
								<div class="vobiz-live-meta">${frappe.utils.escape_html(step.meta)}</div>
							</div>
						</div>
					`).join('')}
				</div>
				${details ? `<div class="vobiz-live-meta" style="margin-top:10px;">${frappe.utils.escape_html(details)}</div>` : ''}
			</div>
		`;
	}

	matching_active_call(row) {
		const active = this.state.active_call || {};
		const tracked = this.state.workdesk_live_call || {};
		if (
			active.name &&
			active.reference_doctype === row.doctype &&
			active.reference_name === row.name
		) {
			return active;
		}
		const last = active.last_call || {};
		if (
			last.name &&
			(last.reference_doctype || active.reference_doctype) === row.doctype &&
			(last.reference_name || active.reference_name) === row.name
		) {
			return last;
		}
		if (
			tracked.name &&
			tracked.reference_doctype === row.doctype &&
			tracked.reference_name === row.name
		) {
			return tracked;
		}
		return null;
	}

	refresh_workdesk_live_call() {
		const callLog = this.state.workdesk_live_call_log;
		if (!callLog || this.state.workdesk_live_polling) return;
		const active = this.state.active_call || {};
		if (active.name === callLog) {
			this.state.workdesk_live_call = active;
			this.render_workdesk_live_call();
			return;
		}

		this.state.workdesk_live_polling = true;
		frappe.call({
			method: 'vobiz_click_to_call.api.call.get_call_status',
			args: { call_log: callLog, sync_provider: 0 }
		}).then((r) => {
			const call = r.message || {};
			if (call.name) {
				this.state.workdesk_live_call = call;
				if ((this.state.active_call || {}).name === call.name) {
					this.state.active_call = this.is_terminal_status(call.status) ? { last_call: call } : call;
				}
				this.render_workdesk_live_call();
				if (this.is_terminal_status(call.status)) {
					this.state.active_call = { last_call: call };
					this.clear_tracked_live_call(call.name);
					this.render_workdesk_live_call();
					this.maybe_prompt_workdesk_disposition(call);
				}
			}
		}).always(() => {
			this.state.workdesk_live_polling = false;
		});
	}

	live_call_steps(call) {
		const flow = call.customer_leg_attempted ? 'Agent First' : (call.call_flow || 'Customer First');
		const first = flow === 'Agent First' ? __('Agent') : __('Customer');
		const second = flow === 'Agent First' ? __('Customer') : __('Agent');
		const firstNumber = flow === 'Agent First' ? call.agent_mobile_display : call.customer_number_display;
		const secondNumber = flow === 'Agent First' ? call.customer_number_display : call.agent_mobile_display;
		const status = call.status || '';
		const terminal = ['Completed', 'Failed', 'Busy', 'No Answer', 'Cancelled', 'Canceled'].includes(status);
		const answeredFirst = Boolean(call.customer_leg_attempted || call.answer_time) || ['Agent Answered', 'Customer Answered', 'Agent Ringing', 'Connected', 'Completed'].includes(status);
		const connected = ['Connected', 'Completed'].includes(status);

		let firstState = 'active';
		let firstMeta = __('Calling {0}...', [first.toLowerCase()]);
		let secondState = 'waiting';
		let secondMeta = __('Waiting for {0} to answer.', [first.toLowerCase()]);

		if (answeredFirst || connected) {
			firstState = 'done';
			firstMeta = __('{0} answered.', [first]);
			secondState = connected ? 'done' : 'active';
			secondMeta = connected ? __('Call connected with {0}.', [second.toLowerCase()]) : __('Calling {0}...', [second.toLowerCase()]);
		}

		if (terminal) {
			if (connected || status === 'Completed') {
				firstState = 'done';
				secondState = 'done';
				firstMeta = __('{0} answered.', [first]);
				secondMeta = __('Call completed.');
			} else if (answeredFirst) {
				firstState = 'done';
				secondState = 'failed';
				firstMeta = __('{0} answered.', [first]);
				secondMeta = this.live_failure_text(call, second);
			} else {
				firstState = 'failed';
				secondState = 'waiting';
				firstMeta = this.live_failure_text(call, first);
				secondMeta = ['terminated', 'provider-hangup'].includes(call.call_status)
                    ? __('Connection was not confirmed.')
                    : __('Not called because {0} did not connect.', [first.toLowerCase()]);
			}
		}

		return [
			{
				state: firstState,
				title: __('{0} leg', [first]),
				meta: `${firstMeta}${firstNumber ? ` ${firstNumber}` : ''}`
			},
			{
				state: secondState,
				title: __('{0} leg', [second]),
				meta: `${secondMeta}${secondNumber ? ` ${secondNumber}` : ''}`
			}
		];
	}

	live_failure_text(call, party) {
		const status = call.status || '';
		const signal = this.normalized_call_signal(call);
        if (['Cancelled', 'Canceled'].includes(status) &&
            ['terminated', 'provider-hangup'].includes(call.call_status)) {
            return __('Call ended; final cause is not confirmed.');
        }

		if (status === 'Busy' || signal.includes('busy')) {
			return __('{0} line was busy.', [party]);
		}
		if (status === 'No Answer' || signal.includes('no-answer') || signal.includes('no answer') || signal.includes('timeout') || signal.includes('unanswered')) {
			return __('{0} did not respond or pick the call.', [party]);
		}
		if (
			status === 'Cancelled' ||
			status === 'Canceled' ||
			signal.includes('cancel') ||
			signal.includes('reject') ||
			signal.includes('decline') ||
			signal.includes('hangup-before-connect') ||
			signal.includes('originator-cancel')
		) {
			return __('{0} cut or rejected the call.', [party]);
		}
		if (signal.includes('hangup') && !['Connected', 'Completed'].includes(status)) {
			return __('{0} cut the call.', [party]);
		}
		return __('{0} call failed.', [party]);
	}

	normalized_call_signal(call) {
		return [
			call.status,
			call.call_status,
			call.dial_status,
			call.hangup_cause,
			call.error_message
		].filter(Boolean).join(' ').toLowerCase().replace(/_/g, '-');
	}

	workdesk_header_html(row, context) {
		const workdesk = context.workdesk || {};
		const agent = workdesk.agent || {};
		const agent_number = agent.external_calls_only ? (frappe.session.user || __('Browser agent')) : (agent.agent_mobile || __('Not mapped'));
		const customer_number = row.phone || __('No phone');
		return `
			<div class="vobiz-workdesk-top">
				<div class="vobiz-workdesk-title">
                        ${row.encounter_name ? '<div class="text-muted">' + __('Patient Encounter') + ': <a href="/app/patient-encounter/' + encodeURIComponent(row.encounter_name) + '">' + frappe.utils.escape_html(row.encounter_name) + '</a></div>' : ''}
					<h3>${frappe.utils.escape_html(row.title || row.name || '')}</h3>
					<div class="vobiz-call-route">
						<span class="vobiz-call-route-chip">${__('Agent')}: ${frappe.utils.escape_html(agent_number)}</span>
						<i class="fa fa-link vobiz-call-route-icon" aria-hidden="true"></i>
						<span class="vobiz-call-route-chip">${__('Customer')}: <span data-workdesk-customer-number>${frappe.utils.escape_html(customer_number)}</span></span>
					</div>
					<div class="text-muted">${frappe.utils.escape_html(row.doctype || '')} • <span data-workdesk-customer-number>${frappe.utils.escape_html(row.phone || __('No phone'))}</span></div>
					${this.workdesk_phone_selector_html(row)}
				</div>
				<div class="vobiz-workdesk-actions">
					<button class="btn btn-primary btn-sm" data-workdesk-action="call"><i class="fa fa-phone"></i> ${__('Start Call')}</button>
					<button class="btn btn-default btn-sm" data-workdesk-action="open-lead"><i class="fa fa-external-link"></i> ${__('Open')} ${frappe.utils.escape_html(row.doctype || this.queue_meta_value('summary_tab_label'))}</button>
					<button class="btn btn-default btn-sm" data-workdesk-action="whatsapp"><i class="fa fa-whatsapp"></i> ${workdesk.whatsapp && workdesk.whatsapp.conversation ? __('Open WhatsApp') : __('WhatsApp')}</button>
					<button class="btn btn-default btn-sm" data-workdesk-action="new-encounter"><i class="fa fa-file-text-o"></i> ${__('Create Encounter')}</button>
				</div>
			</div>
		`;
	}

	workdesk_field_html(label, value, fieldtype, field, row) {
		if (this.is_editable_workdesk_status(field, row)) {
			return this.workdesk_status_field_html(field, row);
		}
		return `
			<div class="vobiz-field">
				<div class="vobiz-field-label">${frappe.utils.escape_html(label || '')}</div>
				<div class="vobiz-field-value">${this.workdesk_field_value_html(value, fieldtype)}</div>
			</div>
		`;
	}

	is_editable_workdesk_status(field, row) {
		return row
			&& ['Patient Encounter', 'Issue'].includes(row.doctype)
			&& field
			&& field.fieldname === 'status'
			&& Array.isArray(field.options)
			&& field.options.length;
	}

	workdesk_status_field_html(field, row) {
		const current = field.value || '';
		return `
			<div class="vobiz-field">
				<div class="vobiz-field-label">${frappe.utils.escape_html(field.label || __('Status'))}</div>
				<select class="form-control input-sm" data-workdesk-status data-reference-doctype="${frappe.utils.escape_html(row.doctype || '')}" data-reference-name="${frappe.utils.escape_html(row.name || '')}">
					${field.options.map(option => `
						<option value="${frappe.utils.escape_html(option)}" ${option === current ? 'selected' : ''}>${frappe.utils.escape_html(option)}</option>
					`).join('')}
				</select>
			</div>
		`;
	}

	workdesk_field_value_html(value, fieldtype) {
		if (value === undefined || value === null || value === '') {
			return '-';
		}
		const text = String(value);
		if (['HTML', 'Text Editor'].includes(fieldtype || '')) {
			if (frappe.utils.sanitize_html) {
				return frappe.utils.sanitize_html(text);
			}
			return frappe.utils.escape_html(this.strip_html(text));
		}
		return frappe.utils.escape_html(text);
	}

	strip_html(value) {
		return String(value || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
	}

	workdesk_encounters_html(workdesk) {
		const rows = workdesk.encounters || [];
		return this.workdesk_related_html(__('Patient Encounters'), workdesk.encounters || [], 'Patient Encounter', (row) => [
			row.patient_name || row.patient || '',
			row.sr_encounter_type || '',
			row.sr_encounter_status || '',
			row.encounter_date || '',
			row.invoiced ? __('Invoiced') : ''
		].filter(Boolean).join(' • '), rows.length ? __('Encounter already present.') : __('No previous encounter found.'), {
			label: __('Create Encounter'),
			action: 'new-encounter',
			icon: 'fa-file-text-o'
		});
	}

	workdesk_clinical_history_html(workdesk) {
		const history = workdesk.clinical_history || {};
		const patient = history.patient || {};
		const rows = history.rows || [];
		if (!patient.name && !rows.length) {
			return `<div class="vobiz-workdesk-card"><div class="vobiz-empty">${__('No linked patient found for clinical history.')}</div></div>`;
		}
		const patient_name = patient.patient_name || patient.first_name || patient.name || '-';
		const patient_id = patient.sr_patient_id || patient.patient_id || patient.name || '-';
		const mobile = patient.mobile || patient.mobile_no || patient.sr_mobile_no || '-';
		const phone = patient.phone || patient.phone_no || patient.sr_phone_no || '-';
		return `
			<div class="vobiz-workdesk-card">
				<h4>${__('Patient Clinical History')}</h4>
				<div class="vobiz-field-grid">
					${this.workdesk_field_html(__('Patient'), patient_name)}
					${this.workdesk_field_html(__('Patient ID'), patient_id)}
					${this.workdesk_field_html(__('Gender'), patient.sex || patient.gender || '-')}
					${this.workdesk_field_html(__('Mobile / Phone'), [mobile, phone].filter((value) => value && value !== '-').join(' / ') || '-')}
				</div>
				<hr>
				<div class="vobiz-clinical-history">
					${rows.map((row) => this.workdesk_clinical_history_row_html(row)).join('') || `<div class="vobiz-empty">${__('No encounters with clinical notes found.')}</div>`}
				</div>
			</div>
		`;
	}

	workdesk_clinical_history_row_html(row) {
		const date = row.encounter_date ? frappe.datetime.str_to_user(row.encounter_date) : '-';
		const practitioner = row.practitioner_name || row.practitioner || '';
		const section = (title, value) => {
			const clean = this.strip_html(value);
			return clean ? `
				<div class="vobiz-clinical-section">
					<div class="vobiz-clinical-label">${frappe.utils.escape_html(title)}</div>
					<div class="vobiz-clinical-text">${frappe.utils.escape_html(clean)}</div>
				</div>
			` : '';
		};
		const medications = row.medications || {};
		return `
			<div class="vobiz-clinical-card">
				<div class="vobiz-clinical-head">
					<strong>${frappe.utils.escape_html(row.name || '')}</strong>
					<span>${frappe.utils.escape_html([date, practitioner].filter(Boolean).join(' / '))}</span>
				</div>
				${section(__('Complaints'), row.sr_complaints)}
				${section(__('Observations'), row.sr_observations)}
				${section(__('Investigations'), row.sr_investigations)}
				${section(__('Diagnosis'), row.sr_diagnosis)}
				${section(__('Notes'), row.sr_notes)}
				${this.workdesk_medication_table_html(__('Ayurvedic Medications'), medications.drug_prescription || [])}
				${this.workdesk_medication_table_html(__('Homeopathy Medications'), medications.sr_homeopathy_drug_prescription || [])}
				${this.workdesk_medication_table_html(__('Allopathy Medications Considered'), medications.sr_allopathy_drug_prescription || [])}
			</div>
		`;
	}

	workdesk_medication_table_html(title, rows) {
		if (!rows.length) return '';
		return `
			<div class="vobiz-clinical-section">
				<div class="vobiz-clinical-label">${frappe.utils.escape_html(title)}</div>
				<div class="vobiz-table-wrap">
					<table class="table table-sm vobiz-clinical-med-table">
						<thead>
							<tr>
								<th>${__('Medication')}</th>
								<th>${__('Dosage')}</th>
								<th>${__('Period')}</th>
								<th>${__('Form')}</th>
								<th>${__('Instruction')}</th>
							</tr>
						</thead>
						<tbody>
							${rows.map((row) => `
								<tr>
									<td>${frappe.utils.escape_html(row.medication || '-')}</td>
									<td>${frappe.utils.escape_html(row.dosage || '-')}</td>
									<td>${frappe.utils.escape_html(row.period || '-')}</td>
									<td>${frappe.utils.escape_html(row.dosage_form || '-')}</td>
									<td>${frappe.utils.escape_html(row.sr_drug_instruction || '-')}</td>
								</tr>
							`).join('')}
						</tbody>
					</table>
				</div>
			</div>
		`;
	}

	workdesk_appointments_html(workdesk) {
		return this.workdesk_related_html(__('Patient Appointments'), workdesk.appointments || [], 'Patient Appointment', (row) => [
			row.patient_name || row.patient || '',
			row.appointment_date || row.appointment_datetime || '',
			row.appointment_time || '',
			row.status || row.department || row.practitioner || ''
		].filter(Boolean).join(' • '), __('No previous appointment found.'), {
			label: __('Create Appointment'),
			action: 'new-appointment',
			icon: 'fa-calendar'
		});
	}

	workdesk_invoices_html(workdesk) {
		return this.workdesk_related_html(__('Sales Invoices'), workdesk.sales_invoices || [], 'Sales Invoice', (row) => [
			row.customer || row.sr_si_patient_id || '',
			row.posting_date || '',
			row.status || '',
			row.grand_total ? frappe.format(row.grand_total, { fieldtype: 'Currency' }) : ''
		].filter(Boolean).join(' • '), __('No sales invoice found.'), {
			label: __('Create Sales Invoice'),
			action: 'new-invoice',
			icon: 'fa-file'
		});
	}

	workdesk_related_html(title, rows, doctype, metaBuilder, emptyText, emptyAction) {
		return `
			<div class="vobiz-workdesk-card">
				<h4>${frappe.utils.escape_html(title)}</h4>
				${rows.map(row => `
					<div class="vobiz-related-row">
						<div>
							<div class="vobiz-related-title">${frappe.utils.escape_html(row.name || '')}</div>
							<div class="vobiz-related-meta">${frappe.utils.escape_html(metaBuilder(row))}</div>
						</div>
						<button class="btn btn-xs btn-default" data-open-doc data-doctype="${frappe.utils.escape_html(doctype)}" data-name="${frappe.utils.escape_html(row.name || '')}">${__('Open')}</button>
					</div>
				`).join('') || this.workdesk_empty_action_html(emptyText, emptyAction)}
				${rows.length && emptyAction ? this.workdesk_inline_action_html(emptyAction) : ''}
			</div>
		`;
	}

	workdesk_empty_action_html(emptyText, emptyAction) {
		if (!emptyAction) {
			return `<div class="vobiz-empty">${frappe.utils.escape_html(emptyText)}</div>`;
		}
		return `
			<div class="vobiz-empty">${frappe.utils.escape_html(emptyText)}</div>
			<div style="margin-top:12px;">
				<button class="btn btn-primary btn-sm" data-workdesk-action="${frappe.utils.escape_html(emptyAction.action)}">
					<i class="fa ${frappe.utils.escape_html(emptyAction.icon || 'fa-plus')}"></i> ${frappe.utils.escape_html(emptyAction.label)}
				</button>
			</div>
		`;
	}

	workdesk_inline_action_html(emptyAction) {
		return `
			<div style="margin-top:12px;">
				<button class="btn btn-primary btn-sm" data-workdesk-action="${frappe.utils.escape_html(emptyAction.action)}">
					<i class="fa ${frappe.utils.escape_html(emptyAction.icon || 'fa-plus')}"></i> ${frappe.utils.escape_html(emptyAction.label)}
				</button>
			</div>
		`;
	}

	workdesk_reports_html(workdesk) {
		const reports = workdesk.reports || {};
		const files = reports.files || [];
		const ocr = reports.ocr || [];
		const insights = reports.insights || [];
		return `
			<div class="vobiz-workdesk-grid">
				<div class="vobiz-workdesk-card">
					<h4>${__('Files / Reports')}</h4>
					${files.map(row => `
						<div class="vobiz-related-row">
							<div>
								<div class="vobiz-related-title">${frappe.utils.escape_html(row.file_name || row.name || '')}</div>
								<div class="vobiz-related-meta">${frappe.utils.escape_html([row.file_type, row.attached_to_doctype, row.attached_to_name].filter(Boolean).join(' • '))}</div>
							</div>
							${row.file_url ? `<a class="btn btn-xs btn-default" target="_blank" rel="noopener" href="${frappe.utils.escape_html(row.file_url)}">${__('Open')}</a>` : ''}
						</div>
					`).join('') || `<div class="vobiz-empty">${__('No reports/files found.')}</div>`}
				</div>
				<div class="vobiz-workdesk-card">
					<h4>${__('AI / OCR Summary')}</h4>
					${ocr.map(row => this.workdesk_text_row(row.name, [row.status, row.confidence ? `${row.confidence}%` : '', row.pipeline].filter(Boolean).join(' • '), row.raw_text)).join('')}
					${insights.map(row => this.workdesk_text_row(row.name, [row.insight_type, row.confidence ? `${row.confidence}%` : '', row.pipeline].filter(Boolean).join(' • '), row.output_json || row.applied_fields)).join('')}
					${(!ocr.length && !insights.length) ? `<div class="vobiz-empty">${__('No AI report summary found.')}</div>` : ''}
				</div>
			</div>
		`;
	}

	workdesk_text_row(title, meta, text) {
		return `
			<div class="vobiz-audio-card">
				<div class="vobiz-related-title">${frappe.utils.escape_html(title || '')}</div>
				<div class="vobiz-related-meta">${frappe.utils.escape_html(meta || '')}</div>
				${text ? `<div class="vobiz-transcript">${frappe.utils.escape_html(String(text)).slice(0, 1200)}</div>` : ''}
			</div>
		`;
	}

	workdesk_vobiz_html(workdesk, history) {
		const vobiz = workdesk.vobiz || {};
		const rows = this.call_history_latest_first(history || vobiz.history || []);
		return `
			<div class="vobiz-workdesk-grid">
				<div class="vobiz-workdesk-card">
					<h4>${__('Vobiz Summary')}</h4>
					<div class="vobiz-field-grid">
						${this.workdesk_field_html(__('Total Calls'), vobiz.total || 0)}
						${this.workdesk_field_html(__('Connected'), vobiz.connected || 0)}
						${this.workdesk_field_html(__('Missed'), vobiz.missed || 0)}
						${this.workdesk_field_html(__('Latest Status'), (vobiz.latest || {}).status || '')}
                        ${rows.filter(r => r.provider_label).map(r => this.workdesk_field_html(r.provider_label, [frappe.datetime.str_to_user(r.creation), r.status, r.duration_label].join(' · '))).join('')}
					</div>
				</div>
				<div class="vobiz-workdesk-card">
					<h4>${__('Audio Recordings')}</h4>
					${this.detail_audio_html(rows)}
				</div>
			</div>
		`;
	}

	workdesk_whatsapp_html(workdesk) {
		const wa = workdesk.whatsapp || {};
		const data = wa.data || {};
		const messages = wa.messages || [];
		if (!wa.available) {
			return `<div class="vobiz-workdesk-card"><div class="vobiz-empty">${frappe.utils.escape_html(wa.message || __('WhatsApp is not available.'))}</div></div>`;
		}
		return `
			<div class="vobiz-workdesk-card">
				<h4>${__('WhatsApp')}</h4>
				<div class="vobiz-related-meta">${frappe.utils.escape_html(data.last_message_preview || data.ai_summary || __('WhatsApp chat preview.'))}</div>
				${wa.conversation ? this.workdesk_whatsapp_messages_html(messages, wa) : `<div class="vobiz-empty">${__('No WhatsApp conversation found for this lead.')}</div>`}
				${wa.conversation ? '' : `
					<div style="margin-top:12px;">
						<button class="btn btn-primary btn-sm" data-workdesk-action="whatsapp"><i class="fa fa-whatsapp"></i> ${__('Find Chat')}</button>
					</div>
				`}
			</div>
		`;
	}

	workdesk_whatsapp_messages_html(messages, wa = {}) {
		const first = messages[0] || {};
		const has_more = wa.has_more ? '1' : '0';
		const before = wa.next_before || first.creation || '';
		if (!messages.length) {
			return `
				<div class="vobiz-wa-chat-list" data-wa-chat-list data-conversation="${frappe.utils.escape_html(wa.conversation || '')}" data-before="" data-has-more="0">
					<div class="vobiz-empty">${__('No WhatsApp messages found.')}</div>
				</div>
				${this.workdesk_whatsapp_composer_html()}
			`;
		}
		return `
			<div class="vobiz-wa-chat-list" data-wa-chat-list data-conversation="${frappe.utils.escape_html(wa.conversation || '')}" data-before="${frappe.utils.escape_html(before || '')}" data-has-more="${has_more}">
				${wa.has_more ? `<div class="vobiz-wa-loader" data-wa-loader>${__('Scroll up to load older messages')}</div>` : ''}
				${messages.map((message) => this.workdesk_whatsapp_message_html(message)).join('')}
			</div>
			${this.workdesk_whatsapp_composer_html()}
		`;
	}

	workdesk_whatsapp_message_html(message) {
		const direction = String(message.direction || '').toLowerCase();
		const side = direction === 'outbound' ? 'outbound' : 'inbound';
		const body = this.workdesk_whatsapp_message_body_text(message);
		const media = this.workdesk_whatsapp_media_html(message);
		const meta = [
			message.direction || '',
			message.sender_type || '',
			message.creation ? frappe.datetime.str_to_user(message.creation) : ''
		].filter(Boolean).join(' • ');
		return `
			<div class="vobiz-wa-message ${side}" data-wa-message="${frappe.utils.escape_html(message.name || '')}">
				<div class="vobiz-wa-message-meta">${frappe.utils.escape_html(meta)}</div>
				${body ? `<div class="vobiz-wa-message-body">${frappe.utils.escape_html(body)}</div>` : ''}
				${media}
				${side === 'outbound' ? this.whatsapp_delivery_status_html(message.name, message.delivery_status) : ''}
			</div>
		`;
	}

	whatsapp_delivery_status_html(message_name, delivery_status) {
		const status = String(delivery_status || 'Pending').toLowerCase();
		const labels = { pending: __('Pending'), sent: __('Sent'), delivered: __('Delivered'), read: __('Read'), failed: __('Failed') };
		const label = labels[status] || __('Unknown');
		const state = labels[status] ? status : 'unknown';
		let icon;
		if (['sent', 'delivered', 'read'].includes(state)) {
			icon = `<svg viewBox="0 0 18 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M1.2 6.4 4.6 9.8 11.7 2.2"/>${state !== 'sent' ? '<path d="M6.1 6.4 9.5 9.8 16.6 2.2"/>' : ''}</svg>`;
		} else {
			icon = `<i class="fa ${state === 'failed' ? 'fa-exclamation-circle' : 'fa-clock-o'}" aria-hidden="true"></i>`;
		}
		return `<span class="vobiz-wa-delivery-status is-${state}" data-wa-status-message="${frappe.utils.escape_html(message_name || '')}" data-wa-status="${state}" title="${frappe.utils.escape_html(label)}" aria-label="${frappe.utils.escape_html(label)}">${icon}<span>${frappe.utils.escape_html(label)}</span></span>`;
	}

	workdesk_whatsapp_message_body_text(message) {
		const body = String(message.body || '').trim();
		const contentType = String(message.content_type || '').toLowerCase();
		if (body && !this.is_generic_whatsapp_media_body(body, contentType)) {
			return body;
		}
		if (!this.workdesk_whatsapp_media_url(message)) {
			return body || `[${message.content_type || __('Message')}]`;
		}
		return '';
	}

	is_generic_whatsapp_media_body(body, contentType) {
		const text = String(body || '').trim().toLowerCase();
		if (!text) return true;
		return [
			'image message received',
			'[image message received]',
			'document message received',
			'[document message received]',
			'video message received',
			'audio message received'
		].includes(text) || (contentType && text === contentType);
	}

	workdesk_whatsapp_media_url(message) {
		const url = String(message.display_media_url || message.media_url || message.attachment_url || '').trim();
		return /^https?:\/\/\S+$/i.test(url) || /^\/(?:private\/)?files\/\S+$/.test(url) ? url : '';
	}

	workdesk_whatsapp_media_html(message) {
		const url = this.workdesk_whatsapp_media_url(message);
		if (!url) return '';
		const kind = String(message.media_content_type || message.content_type || '').toLowerCase();
		const safe = frappe.utils.escape_html(url);
		const is_image = ['image', 'sticker'].includes(kind) || /\.(png|jpe?g|gif|webp|bmp|svg|avif)(\?|#|$)/i.test(url);
		const is_video = kind === 'video' || /\.(mp4|webm|mov)(\?|#|$)/i.test(url);
		const is_audio = kind === 'audio' || /\.(mp3|ogg|oga|wav|m4a|aac)(\?|#|$)/i.test(url);
		const download = `<a class="btn btn-link btn-xs" href="${safe}" data-wa-media-download download>${__('Download')}</a>`;
		if (is_image) return `<a class="vobiz-wa-media" href="${safe}" data-wa-image-view data-wa-media-url="${safe}" aria-label="${__('View image')}" target="_blank" rel="noopener noreferrer"><img class="vobiz-wa-image" src="${safe}" alt="${__('WhatsApp image')}" loading="lazy"></a><div>${download}</div>`;
		if (is_video || is_audio) {
			const tag = is_video ? 'video' : 'audio';
			return `<${tag} controls preload="none" data-wa-playback style="display:block;max-width:100%;width:${is_video ? '320' : '280'}px;${is_video ? 'max-height:260px;' : ''}" src="${safe}"></${tag}><div><a class="btn btn-link btn-xs" href="${safe}" target="_blank" rel="noopener noreferrer">${__('Open original')}</a>${download}</div>`;
		}
		return `<a class="vobiz-wa-media vobiz-wa-media-link" href="${safe}" target="_blank" rel="noopener noreferrer"><i class="fa fa-file-o"></i><span>${frappe.utils.escape_html(message.file_name || message.media_content_type || message.content_type || __('Attachment'))}</span></a><div>${download}</div>`;
	}

	whatsapp_media_proxy_url($body, message, download = false) {
		const args = { message: String(message), ...$body.data('whatsapp-reference') };
		if (download) args.download = 1;
		return '/api/method/vobiz_click_to_call.api.console.get_whatsapp_message_media?'
			+ Object.entries(args).filter(([, value]) => value != null && value !== '').map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&');
	}

	prepare_whatsapp_media_download($body, event) {
		const $link = $(event.currentTarget);
		const message = $link.closest('[data-wa-message]').attr('data-wa-message');
		if (message && /^https?:\/\//i.test($link.attr('href') || '')) {
			$link.attr('href', this.whatsapp_media_proxy_url($body, message, true));
		}
	}

	close_whatsapp_media_viewer() {
		const viewer = this.whatsapp_media_viewer;
		this.whatsapp_media_viewer = null;
		if (viewer) viewer.dialog.hide();
	}

	open_whatsapp_media_viewer($body, clicked) {
		const view = this.active_whatsapp_view();
		if (!view || view.$body.get(0) !== $body.get(0)) return;
		const items = [];
		let selected = 0;
		$body.find('[data-wa-image-view]').each((_, element) => {
			const $link = $(element);
			const url = this.workdesk_whatsapp_media_url({ media_url: $link.attr('data-wa-media-url') });
			if (!url) return;
			if (element === clicked) selected = items.length;
			const $message = $link.closest('[data-wa-message]');
			items.push({ url, name: $message.attr('data-wa-message'), caption: $message.find('.vobiz-wa-message-body').text() || __('Image') });
		});
		if (!items.length) return;
		this.close_whatsapp_media_viewer();
		const dialog = new frappe.ui.Dialog({
			title: __('WhatsApp images'), size: 'large',
			fields: [{ fieldname: 'viewer', fieldtype: 'HTML', options: `
				<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
					<button class="btn btn-default btn-sm" type="button" data-wa-viewer-prev aria-label="${__('Previous image')}">${__('Previous')}</button>
					<span data-wa-viewer-count></span>
					<button class="btn btn-default btn-sm" type="button" data-wa-viewer-next aria-label="${__('Next image')}">${__('Next')}</button>
					<button class="btn btn-default btn-sm" type="button" data-wa-viewer-zoom-out aria-label="${__('Zoom out')}">&minus;</button>
					<button class="btn btn-default btn-sm" type="button" data-wa-viewer-reset title="${__('Fit image')}" aria-label="${__('Fit image')}">${__('Fit')}</button>
					<button class="btn btn-default btn-sm" type="button" data-wa-viewer-zoom-in aria-label="${__('Zoom in')}">+</button>
					<a class="btn btn-default btn-sm" data-wa-viewer-open target="_blank" rel="noopener noreferrer">${__('Open original')}</a>
					<a class="btn btn-default btn-sm" data-wa-viewer-download download>${__('Download')}</a>
				</div>
				<div data-wa-viewer-status role="status" aria-live="polite"></div>
				<div data-wa-viewer-stage style="height:60vh;overflow:auto;background:#f8fafc;border-radius:8px;"></div>
				<div data-wa-viewer-caption style="white-space:pre-wrap;overflow-wrap:anywhere;margin-top:8px;"></div>` }]
		});
		const viewer = { dialog, items, index: selected, scale: 1 };
		this.whatsapp_media_viewer = viewer;
		const $root = dialog.$wrapper;
		const $stage = $root.find('[data-wa-viewer-stage]');
		const zoom = () => {
			const $image = $stage.find('img');
			const image = $image.get(0);
			if (!image) return;
			const width = image.naturalWidth || $stage.width() || 600;
			const height = image.naturalHeight || width;
			const fit = Math.min(width, $stage.width() || width, ($stage.height() || 500) * width / height);
			$image.css({ width: fit * viewer.scale + 'px', maxWidth: 'none', height: 'auto' });
			$root.find('[data-wa-viewer-zoom-out]').prop('disabled', viewer.scale <= 0.5);
			$root.find('[data-wa-viewer-zoom-in]').prop('disabled', viewer.scale >= 4);
			$root.find('[data-wa-viewer-reset]').text(Math.round(viewer.scale * 100) + '%');
		};
		const render = () => {
			const item = items[viewer.index];
			viewer.scale = 1;
			$stage.empty();
			$root.find('[data-wa-viewer-count]').text((viewer.index + 1) + ' / ' + items.length);
			$root.find('[data-wa-viewer-prev], [data-wa-viewer-next]').prop('disabled', items.length < 2);
			$root.find('[data-wa-viewer-caption]').text(item.caption);
			$root.find('[data-wa-viewer-open]').attr('href', item.url);
			$root.find('[data-wa-viewer-download]').attr('href', /^https?:\/\//i.test(item.url) && item.name ? this.whatsapp_media_proxy_url($body, item.name, true) : item.url);
			$root.find('[data-wa-viewer-status]').text(__('Loading image...'));
			const $image = $('<img>', { alt: item.caption, style: 'display:block;margin:0 auto;', referrerpolicy: 'no-referrer' });
			let retried = false;
			const current = () => this.whatsapp_media_viewer === viewer && $stage.find('img').get(0) === $image.get(0);
			$image.on('load', () => { if (current()) { $root.find('[data-wa-viewer-status]').text(''); zoom(); } });
			$image.on('error', () => {
				if (!current()) return;
				if (!retried && item.name && /^https?:\/\//i.test(item.url)) {
					retried = true;
					$image.attr('src', this.whatsapp_media_proxy_url($body, item.name));
					return;
				}
				$image.hide();
				$root.find('[data-wa-viewer-status]').text(__('Image could not be loaded. Try Open original or Download.'));
			});
			$stage.append($image);
			$image.attr('src', item.url);
			zoom();
		};
		const move = delta => { viewer.index = (viewer.index + delta + items.length) % items.length; render(); };
		$root.on('click', '[data-wa-viewer-prev]', () => move(-1));
		$root.on('click', '[data-wa-viewer-next]', () => move(1));
		$root.on('click', '[data-wa-viewer-zoom-in]', () => { viewer.scale = Math.min(4, viewer.scale + 0.25); zoom(); });
		$root.on('click', '[data-wa-viewer-zoom-out]', () => { viewer.scale = Math.max(0.5, viewer.scale - 0.25); zoom(); });
		$root.on('click', '[data-wa-viewer-reset]', () => { viewer.scale = 1; zoom(); });
		$root.on('keydown', event => {
			if (!['Escape', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
			event.preventDefault(); event.stopPropagation();
			if (event.key === 'Escape') this.close_whatsapp_media_viewer();
			else move(event.key === 'ArrowLeft' ? -1 : 1);
		});
		$root.on('hidden.bs.modal', () => { if (this.whatsapp_media_viewer === viewer) this.whatsapp_media_viewer = null; $stage.empty(); });
		dialog.show();
		render();
	}

	workdesk_whatsapp_composer_html() {
		const emojis = ['😀', '😊', '🙏', '👍', '❤️', '😂', '🎉', '✅', '📞', '💊', '🩺', '💬', '🙌', '😇', '🤝', '⭐'];
		return `
			<div class="vobiz-wa-composer">
				<div class="vobiz-wa-attach-wrap">
					<button class="vobiz-wa-icon-btn" type="button" data-wa-attach title="${__('Attach')}"><i class="fa fa-plus"></i></button>
					<div class="vobiz-wa-menu" data-wa-attach-menu>
						<button type="button" data-wa-attach-action="image"><i class="fa fa-image"></i> ${__('Photo')}</button>
						<button type="button" data-wa-attach-action="document"><i class="fa fa-file-text-o"></i> ${__('Document')}</button>
						<button type="button" data-wa-attach-action="audio"><i class="fa fa-volume-up"></i> ${__('Audio')}</button>
						<button type="button" data-wa-attach-action="sticker"><i class="fa fa-sticky-note-o"></i> ${__('Sticker')}</button>
					</div>
				</div>
				<button class="vobiz-wa-icon-btn" type="button" data-wa-template title="${__('Template')}"><i class="fa fa-file-text-o"></i></button>
				<div class="vobiz-wa-emoji-wrap">
					<button class="vobiz-wa-icon-btn" type="button" data-wa-emoji title="${__('Emoji')}"><i class="fa fa-smile-o"></i></button>
					<div class="vobiz-wa-menu vobiz-wa-emoji-menu" data-wa-emoji-menu>
						${emojis.map((emoji) => `<button type="button" data-wa-emoji-value="${emoji}">${emoji}</button>`).join('')}
					</div>
				</div>
				<textarea class="form-control" data-wa-reply placeholder="${__('Type a message')}"></textarea>
				<button class="vobiz-wa-send" type="button" data-wa-send title="${__('Send')}"><i class="fa fa-paper-plane"></i></button>
			</div>
		`;
	}

	handle_workdesk_action(action, row, context, $body) {
		const workdesk = context.workdesk || {};
		if (action === 'call') {
			return this.handle_workdesk_primary_action(row);
		} else if (action === 'open-lead') {
			this.remember_workdesk_return(row);
			frappe.set_route('Form', row.doctype, row.name);
		} else if (action === 'new-encounter') {
			this.new_doc_with_defaults('Patient Encounter', (workdesk.create_defaults || {})['Patient Encounter'] || {}, row);
		} else if (action === 'save-note') {
			this.save_workdesk_note(row, $body);
		} else if (action === 'new-appointment') {
			this.new_doc_with_defaults('Patient Appointment', (workdesk.create_defaults || {})['Patient Appointment'] || {}, row);
		} else if (action === 'new-invoice') {
			this.new_doc_with_defaults('Sales Invoice', (workdesk.create_defaults || {})['Sales Invoice'] || {}, row);
		} else if (action === 'whatsapp') {
			if ($body && $body.length) {
				$body.find('[data-detail-tab="whatsapp"]').trigger('click');
			}
			setTimeout(() => this.open_whatsapp(row, $body), 60);
		}
	}

	save_workdesk_status(row, context, $select) {
		const status = ($select.val() || '').trim();
		if (!row || !row.doctype || !row.name || !status) {
			return;
		}

		$select.prop('disabled', true);
		frappe.call({
			method: 'vobiz_click_to_call.api.console.update_reference_status',
			type: 'POST',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				status
			}
		}).then(() => {
			row.status = status;
			const fields = (((context || {}).workdesk || {}).lead || {}).fields || [];
			const field = fields.find(item => item.fieldname === 'status');
			if (field) {
				field.value = status;
			}
			frappe.show_alert({ message: __('Status updated'), indicator: 'green' });
			this.load();
		}).always(() => {
			$select.prop('disabled', false);
		});
	}

	save_workdesk_note(row, $body) {
		const $input = ($body || this.state.active_workdesk_body).find('[data-workdesk-note]').first();
		const note = ($input.val() || '').trim();
		if (!note) {
			frappe.show_alert({ message: __('Add a note first.'), indicator: 'orange' });
			return;
		}
		frappe.call({
			method: 'vobiz_click_to_call.api.console.save_reference_note',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				note
			},
			type: 'POST'
		}).then(() => {
			$input.val('');
			frappe.show_alert({ message: __('Note saved'), indicator: 'green' });
		});
	}

	new_doc_with_defaults(doctype, defaults, row) {
		if (row) {
			this.remember_workdesk_return(row);
		}
		const clean = {};
		Object.keys(defaults || {}).forEach(key => {
			if (defaults[key]) clean[key] = defaults[key];
		});
		frappe.new_doc(doctype, clean);
	}

	open_whatsapp(row, $body) {
		frappe.call('vobiz_click_to_call.api.console.get_whatsapp_conversation', {
			reference_doctype: row.doctype,
			reference_name: row.name
		}).then((r) => {
			const message = r.message || {};
			if (message.success && message.conversation) {
				if ($body && $body.length) {
					this.refresh_inline_whatsapp($body, message.conversation);
				}
			} else {
				frappe.msgprint(message.message || __('No WhatsApp conversation found for this lead.'));
			}
		});
	}

	active_whatsapp_view() {
		if (!this.is_console_visible() || document.hidden) return null;
		const $body = this.state.active_workdesk_body;
		if (!$body || !$body.length) return null;
		const $list = $body.find('[data-wa-chat-list]').first();
		const element = $list.get(0);
		const conversation = $list.attr('data-conversation');
		if (!element || !conversation || !document.documentElement.contains(element)) return null;
		return { $body, $list, element, conversation };
	}

	is_current_whatsapp_view(view) {
		const current = this.active_whatsapp_view();
		return !!current && current.element === view.element && current.conversation === view.conversation;
	}

	stop_whatsapp_sync() {
		if (this.whatsapp_attachment_dialog) this.whatsapp_attachment_dialog.hide();
		this.close_whatsapp_media_viewer();
		const $body = this.state && this.state.active_workdesk_body;
		if ($body) $body.find('[data-wa-playback]').each((_, media) => { if (typeof media.pause === 'function') media.pause(); });
		clearTimeout(this.whatsapp_sync_timer);
		this.whatsapp_sync_timer = null;
		this.whatsapp_sync_request = null;
		this.whatsapp_read_request = null;
		this.whatsapp_status_priority = new Set();
		this.whatsapp_status_offset = 0;
	}

	schedule_whatsapp_sync(delay = 10000) {
		clearTimeout(this.whatsapp_sync_timer);
		this.whatsapp_sync_timer = null;
		if (!this.active_whatsapp_view()) return;
		this.whatsapp_sync_timer = setTimeout(() => this.sync_inline_whatsapp(), delay);
	}

	handle_whatsapp_message(payload) {
		const view = this.active_whatsapp_view();
		if (!view || String(payload.conversation || '') !== view.conversation) return;
		view.$list.data('wa-read-state', null);
		// Fetch through the console's permission checks instead of trusting broadcast content.
		this.schedule_whatsapp_sync(150);
	}

	handle_whatsapp_status(payload) {
		const view = this.active_whatsapp_view();
		if (!view || String(payload.conversation || '') !== view.conversation) return;
		this.whatsapp_status_priority = this.whatsapp_status_priority || new Set();
		if (payload.message) this.whatsapp_status_priority.add(String(payload.message));
		this.schedule_whatsapp_sync(150);
	}

	whatsapp_status_message_names(view) {
		const names = [];
		view.$list.find('[data-wa-status-message]').each((_, el) => names.push(el.getAttribute('data-wa-status-message')));
		if (!names.length) return [];
		const visible = new Set(names);
		const selected = new Set([...(this.whatsapp_status_priority || [])].filter(name => visible.has(name)).slice(0, 100));
		this.whatsapp_status_priority = new Set();
		let offset = (this.whatsapp_status_offset || 0) % names.length;
		for (let count = 0; count < names.length && selected.size < 100; count++) {
			selected.add(names[offset]);
			offset = (offset + 1) % names.length;
		}
		this.whatsapp_status_offset = offset;
		return [...selected];
	}

	update_whatsapp_message_statuses(view, statuses) {
		const updates = new Map(statuses.map(row => [String(row.name), row.delivery_status]));
		view.$list.find('[data-wa-status-message]').each((_, el) => {
			const name = el.getAttribute('data-wa-status-message');
			if (!updates.has(name)) return;
			const status = String(updates.get(name) || 'Pending').toLowerCase();
			if (el.getAttribute('data-wa-status') === status) return;
			$(el).replaceWith(this.whatsapp_delivery_status_html(name, updates.get(name)));
		});
	}

	can_send_workdesk_whatsapp($body) {
		const view = this.active_whatsapp_view();
		return !!view && view.$body.get(0) === $body.get(0) && !view.$list.data('wa-sending');
	}

	update_whatsapp_unread_count(conversation, count) {
		let changed = false;
		for (const row of this.state.queue || []) {
			if (String(row.whatsapp_conversation || '') !== String(conversation)) continue;
			if (Number(row.whatsapp_unread_count || 0) === count) continue;
			row.whatsapp_unread_count = count;
			changed = true;
		}
		if (changed) this.render_queue();
	}

	async mark_visible_whatsapp_read(view) {
		if (!this.is_current_whatsapp_view(view)) return;
		const snapshot = view.$list.data('wa-read-state');
		if (!snapshot || !snapshot.read_version || !snapshot.unread_count) return;
		if (view.element.scrollHeight - view.element.scrollTop - view.element.clientHeight > 96) return;
		if (this.whatsapp_read_request && this.whatsapp_read_request.element === view.element) return;
		const request = { element: view.element, snapshot };
		this.whatsapp_read_request = request;
		try {
			const response = await frappe.call({
				method: 'vobiz_click_to_call.api.console.mark_whatsapp_read',
				type: 'POST',
				args: {
					...view.$body.data('whatsapp-reference'),
					conversation: view.conversation,
					read_version: snapshot.read_version
				},
				freeze: false,
				silent: true
			});
			if (this.whatsapp_read_request !== request || !this.is_current_whatsapp_view(view)) return;
			const result = response.message || {};
			if (!result.success) return;
			if (result.marked_read && view.$list.data('wa-read-state') === snapshot) {
				view.$list.data('wa-read-state', { ...snapshot, unread_count: 0 });
				this.update_whatsapp_unread_count(view.conversation, 0);
				const notifications = window.wa_chat_hub && window.wa_chat_hub.notifications;
				if (notifications && notifications.refresh_count) notifications.refresh_count();
			} else {
				this.schedule_whatsapp_sync(150);
			}
		} catch (err) {
			// Keep the unread state and retry after the next successful message refresh.
		} finally {
			if (this.whatsapp_read_request === request) this.whatsapp_read_request = null;
		}
	}

	async sync_inline_whatsapp() {
		const view = this.active_whatsapp_view();
		if (!view) return;
		if (view.$list.attr('data-loading') === '1') {
			this.schedule_whatsapp_sync(150);
			return;
		}
		if (this.whatsapp_sync_request && this.whatsapp_sync_request.element === view.element) {
			this.whatsapp_sync_request.pending = true;
			return;
		}
		const request = { element: view.element, pending: false };
		this.whatsapp_sync_request = request;
		let has_more = false;
		try {
			const after_message = view.$list.find('[data-wa-message]').last().attr('data-wa-message') || '';
			const response = await frappe.call({
				method: 'vobiz_click_to_call.api.console.get_whatsapp_messages',
				args: {
					...view.$body.data('whatsapp-reference'),
					conversation: view.conversation,
					limit: 100,
					after_message,
					status_message_names: JSON.stringify(this.whatsapp_status_message_names(view))
				},
				freeze: false,
				silent: true
			});
			if (this.whatsapp_sync_request !== request || !this.is_current_whatsapp_view(view)) return;
			if (view.$list.attr('data-loading') === '1') {
				request.pending = true;
				return;
			}
			const page = response.message || {};
			if (!page.success) throw new Error('WhatsApp refresh failed');
			this.append_live_whatsapp_messages(view, page.messages || []);
			this.update_whatsapp_message_statuses(view, page.message_statuses || []);
			if (!after_message) {
				view.$list.attr('data-before', page.next_before || '');
				view.$list.attr('data-has-more', page.has_more ? '1' : '0');
			}
			has_more = !!page.has_more_after;
			view.$list.data('wa-read-state', has_more ? null : {
				read_version: page.read_version,
				unread_count: Number(page.unread_count || 0)
			});
			this.update_whatsapp_unread_count(view.conversation, Number(page.unread_count || 0));
			if (!has_more) this.mark_visible_whatsapp_read(view);
		} catch (err) {
			// Preserve the draft and retry through the normal live-update schedule.
		} finally {
			if (this.whatsapp_sync_request === request) {
				this.whatsapp_sync_request = null;
				this.schedule_whatsapp_sync(has_more || request.pending ? 150 : 10000);
			}
		}
	}

	append_live_whatsapp_messages(view, messages) {
		const { $list, element } = view;
		const at_bottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 96;
		const known = new Set();
		$list.find('[data-wa-message]').each((_, el) => known.add(el.getAttribute('data-wa-message')));
		let pinned_top = null;
		const pin_to_bottom = () => {
			element.scrollTop = element.scrollHeight;
			pinned_top = element.scrollTop;
		};
		let appended = false;
		for (const message of messages) {
			const name = String(message.name || '');
			if (!name || known.has(name)) continue;
			known.add(name);
			const $message = $(this.workdesk_whatsapp_message_html(message));
			$list.find('.vobiz-empty').remove();
			$list.append($message);
			appended = true;
			$message.find('img').one('load', () => {
				if (at_bottom && element.scrollTop === pinned_top && this.is_current_whatsapp_view(view)) pin_to_bottom();
			});
		}
		if (appended && at_bottom) pin_to_bottom();
	}

	refresh_inline_whatsapp($body, conversation) {
		frappe.call('vobiz_click_to_call.api.console.get_whatsapp_messages', {
			...$body.data('whatsapp-reference'),
			conversation,
			limit: VOBIZ_WHATSAPP_PAGE_SIZE
		}).then((r) => {
			const page = r.message || {};
			const wa = {
				conversation,
				has_more: page.has_more,
				next_before: page.next_before
			};
			const html = this.workdesk_whatsapp_messages_html(page.messages || [], wa);
			const $chat = $(html).filter('[data-wa-chat-list]');
			const $existing = $body.find('[data-wa-chat-list]').first();
			if ($existing.length) {
				$existing.replaceWith($chat);
			} else {
				$body.find('.vobiz-empty').last().replaceWith($chat);
			}
			$body.find('[data-workdesk-action="whatsapp"]').closest('div').remove();
			if (!$body.find('[data-wa-reply]').length) {
				$body.find('.vobiz-workdesk-card').append(this.workdesk_whatsapp_composer_html());
			}
			this.scroll_whatsapp_to_bottom($body);
			this.schedule_whatsapp_sync(0);
		});
	}

	load_more_whatsapp_messages($list) {
		if (!$list || !$list.length || $list.attr('data-loading') === '1' || $list.attr('data-has-more') !== '1') return;

		const conversation = $list.attr('data-conversation');
		const before = $list.attr('data-before');
		if (!conversation || !before) return;

		const el = $list.get(0);
		const old_height = el.scrollHeight;
		const old_top = el.scrollTop;
		$list.attr('data-loading', '1');
		$list.find('[data-wa-loader]').text(__('Loading older messages...'));
		frappe.call('vobiz_click_to_call.api.console.get_whatsapp_messages', {
			...$list.closest('[data-wa-reference]').data('whatsapp-reference'),
			conversation,
			limit: VOBIZ_WHATSAPP_PAGE_SIZE,
			before
		}).then((r) => {
			const page = r.message || {};
			const messages = page.messages || [];
			$list.find('[data-wa-loader]').remove();
			if (messages.length) {
				$list.prepend(messages.map((message) => this.workdesk_whatsapp_message_html(message)).join(''));
			}
			if (page.has_more) {
				$list.prepend(`<div class="vobiz-wa-loader" data-wa-loader>${__('Scroll up to load older messages')}</div>`);
			}
			$list.attr('data-before', page.next_before || before);
			$list.attr('data-has-more', page.has_more ? '1' : '0');
			el.scrollTop = el.scrollHeight - old_height + old_top;
		}).always(() => {
			$list.attr('data-loading', '0');
		});
	}

	send_workdesk_whatsapp($body) {
		if (!this.can_send_workdesk_whatsapp($body)) return;
		const $list = $body.find('[data-wa-chat-list]').first();
		const conversation = $list.attr('data-conversation');
		const $input = $body.find('[data-wa-reply]').first();
		const body = ($input.val() || '').trim();
		if (!conversation || !body) return;

		const $button = $body.find('[data-wa-send]').first();
		$list.data('wa-sending', true);
		$button.prop('disabled', true);
		frappe.call({
			method: 'vobiz_click_to_call.api.console.send_whatsapp_reply',
			args: { conversation, body, ...$body.data('whatsapp-reference') },
			type: 'POST'
		}).then((r) => {
			if (!r.message || !r.message.success) {
				frappe.msgprint({ title: __('Send failed'), indicator: 'red',
					message: frappe.utils.escape_html(((r.message || {}).result || {}).error || __('Message could not be sent. Your draft has been kept.')) });
				this.schedule_whatsapp_sync(0);
				return;
			}
			$input.val('');
			this.refresh_inline_whatsapp($body, conversation);
		}).always(() => {
			$list.data('wa-sending', false);
			$button.prop('disabled', false);
			this.schedule_whatsapp_sync(0);
		});
	}

	insert_workdesk_emoji($body, emoji) {
		const input = $body.find('[data-wa-reply]').get(0);
		if (!input || !emoji) return;
		const start = input.selectionStart || 0;
		const end = input.selectionEnd || 0;
		const value = input.value || '';
		input.value = `${value.slice(0, start)}${emoji}${value.slice(end)}`;
		input.focus();
		const next = start + String(emoji).length;
		input.setSelectionRange(next, next);
	}

	whatsapp_attachment_error(file, kind) {
		if (!file) return __('Choose a file first.');
		if (file.size === 0) return __('File is empty.');
		const mime = String(file.type || '').toLowerCase().split(';')[0];
		if (kind === 'image' && !mime.startsWith('image/')) return __('Only image files are supported here.');
		if (kind === 'audio') {
			const supported = ['audio/aac', 'audio/x-aac', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/amr', 'audio/ogg', 'audio/x-ogg'];
			const generic = ['', 'application/octet-stream', 'application/ogg'].includes(mime);
			if (!supported.includes(mime) && !(generic && /\.(aac|mp3|m4a|amr|ogg|opus)$/i.test(file.name))) return __('Choose MP3, AAC, M4A, AMR or OGG/Opus audio.');
			if (file.size > 16 * 1024 * 1024) return __('Audio must be 16 MB or smaller.');
		}
		if (kind === 'sticker') {
			if (mime !== 'image/webp' && !(['', 'application/octet-stream'].includes(mime) && /\.webp$/i.test(file.name))) return __('Choose a WebP sticker.');
			if (file.size > 500 * 1024) return __('Stickers must be 500 KB or smaller.');
		}
		return '';
	}

	setup_whatsapp_attachment_preview(dialog, kind) {
		let object_url = null;
		const $stage = dialog.$wrapper.find('[data-wa-attachment-preview]');
		const release = () => {
			$stage.find('audio').each((_, media) => { media.pause(); media.removeAttribute('src'); media.load(); });
			$stage.empty();
			if (object_url) URL.revokeObjectURL(object_url);
			object_url = null;
		};
		dialog.$wrapper.on('change', 'input[type="file"]', event => {
			release();
			const file = event.currentTarget.files[0];
			if (!file) return;
			const error = this.whatsapp_attachment_error(file, kind);
			if (error) { $stage.text(error); return; }
			try { object_url = URL.createObjectURL(file); }
			catch (err) { $stage.text(__('Preview is unavailable in this browser.')); return; }
			const $media = kind === 'audio'
				? $('<audio>', { controls: true, preload: 'metadata', style: 'width:100%;margin-top:12px' })
				: $('<img>', { alt: __('Sticker preview'), style: 'display:block;max-width:100%;max-height:240px;margin:12px auto;object-fit:contain' });
			$media.one('error', () => $('<div>', { class: 'text-muted', text: __('This file cannot be previewed in your browser.') }).appendTo($stage));
			$media.attr('src', object_url).appendTo($stage);
		});
		dialog.$wrapper.one('hidden.bs.modal', () => {
			dialog.wa_attachment_closed = true;
			release();
			if (this.whatsapp_attachment_dialog === dialog) this.whatsapp_attachment_dialog = null;
		});
	}

	open_workdesk_attachment_dialog($body, kind) {
		if (!this.can_send_workdesk_whatsapp($body)) return;
		const conversation = $body.find('[data-wa-chat-list]').first().attr('data-conversation');
		if (!conversation) {
			frappe.show_alert({ message: __('No WhatsApp conversation selected.'), indicator: 'orange' });
			return;
		}
		const config = {
			image: { title: __('Send Photo'), type: 'Image', accept: 'image/*' },
			document: { title: __('Send Document'), type: 'Document', accept: '.pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx,application/pdf,text/plain,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation' },
			audio: { title: __('Send Audio'), type: 'Audio', accept: '.mp3,.aac,.m4a,.amr,.ogg,.opus,audio/mpeg,audio/aac,audio/mp4,audio/amr,audio/ogg', help: __('MP3, AAC, M4A, AMR or OGG/Opus. Maximum 16 MB.') },
			sticker: { title: __('Send Sticker'), type: 'Sticker', accept: '.webp,image/webp', help: __('WebP, 512 x 512 pixels. Maximum 100 KB for static or 500 KB for animated stickers.') },
		}[kind];
		if (!config) return;
		const preview = ['audio', 'sticker'].includes(kind);
		const input_id = `vobiz-wa-${kind}-upload`;
		const reference = { ...$body.data('whatsapp-reference') };
		let sending = false;
		const dialog = new frappe.ui.Dialog({
			title: config.title,
			fields: [
				{
					fieldname: 'file_upload', fieldtype: 'HTML',
					options: `<label for="${input_id}">${__('Choose a file')}</label><input type="file" class="form-control" id="${input_id}" accept="${config.accept}" />${preview ? `<p class="text-muted" style="margin-top:8px">${frappe.utils.escape_html(config.help)}</p><div data-wa-attachment-preview aria-live="polite"></div>` : ''}`
				},
				...(!preview ? [{ fieldname: 'caption', fieldtype: 'Small Text', label: kind === 'image' ? __('Caption') : __('File Name / Caption') }] : [])
			],
			primary_action_label: __('Upload & Send'),
			primary_action: (values = {}) => {
				if (sending || !this.can_send_workdesk_whatsapp($body)) return;
				const file_input = dialog.$wrapper.find(`#${input_id}`).get(0);
				const file = file_input && file_input.files && file_input.files[0];
				const error = this.whatsapp_attachment_error(file, kind);
				if (error) { frappe.show_alert({ message: error, indicator: 'orange' }); return; }
				sending = true;
				if (file_input) file_input.disabled = true;
				dialog.get_primary_btn().prop('disabled', true).text(__('Uploading...'));
				return this.upload_workdesk_whatsapp_file(conversation, file, kind, reference)
					.then((upload) => {
						if (dialog.wa_attachment_closed) return;
						if ($body.find('[data-wa-chat-list]').first().attr('data-conversation') !== conversation) throw new Error(__('The selected conversation changed. Reopen the attachment dialog.'));
						return this.send_workdesk_whatsapp_media($body, conversation, {
							body: preview ? '' : values.caption || '', content_type: config.type,
							media_url: upload.provider_file_url || upload.media_url,
							display_media_url: upload.file_url || upload.media_url,
							attachment_file: upload.file, file_name: upload.file_name || file.name,
							file_size: upload.file_size || ''
						});
					})
					.then(() => dialog.hide())
					.catch((err) => {
						frappe.msgprint({ title: __('Send failed'), message: frappe.utils.escape_html((err && err.message) || __('Could not upload and send file.')), indicator: 'red' });
					})
					.finally(() => {
						sending = false;
						if (file_input) file_input.disabled = false;
						dialog.get_primary_btn().prop('disabled', false).text(__('Upload & Send'));
					});
			}
		});
		if (preview) {
			if (this.whatsapp_attachment_dialog) this.whatsapp_attachment_dialog.hide();
			this.whatsapp_attachment_dialog = dialog;
			this.setup_whatsapp_attachment_preview(dialog, kind);
		}
		dialog.show();
	}

	open_workdesk_template_dialog($body) {
		const conversation = $body.find('[data-wa-chat-list]').first().attr('data-conversation');
		if (!conversation) {
			frappe.show_alert({ message: __('No WhatsApp conversation selected.'), indicator: 'orange' });
			return;
		}

		frappe.call('vobiz_click_to_call.api.console.get_whatsapp_templates', {
			...$body.data('whatsapp-reference'),
			conversation
		}).then((r) => {
			const response = r.message || {};
			const templates = response.templates || [];
			if (!response.success || !templates.length) {
				frappe.msgprint(response.message || __('No templates enabled for this account. Contact your administrator.'));
				return;
			}
			this.show_workdesk_template_dialog($body, conversation, templates);
		});
	}

	template_variable_slots(template, section) {
		if (section === 'header' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(template.header_format || '').toUpperCase())) return [];
		const supplied = Array.isArray(template[section + '_variables']) ? template[section + '_variables'] : [];
		const text = String(template[section + '_preview'] || '');
		const indices = new Set();
		for (const slot of supplied) if (Number.isInteger(Number(slot.index)) && Number(slot.index) > 0) indices.add(Number(slot.index));
		for (const match of text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) if (Number(match[1]) > 0) indices.add(Number(match[1]));
		for (let index = 1; index <= Number(template[section + '_variable_count'] || 0); index++) indices.add(index);
		return [...indices].sort((a, b) => a - b).map(index => {
			const source = supplied.find(slot => Number(slot.index) === index) || {};
			const placeholder = '{{' + index + '}}';
			const position = text.indexOf(placeholder);
			return { index, placeholder, section,
				context: source.context || (position < 0 ? placeholder : text.slice(Math.max(0, position - 35), position + placeholder.length + 35)) };
		});
	}

	template_variable_fields_html(template) {
		const escape = frappe.utils.escape_html;
		const sections = ['header', 'body'].map(section => {
			const slots = this.template_variable_slots(template, section);
			if (!slots.length) return '';
			const title = section === 'header' ? __('Header variables') : __('Message variables');
			return `<fieldset style="margin:12px 0;border:0;padding:0"><legend style="font-size:14px;margin-bottom:8px">${escape(title)}</legend>${slots.map(slot => `
				<div class="form-group">
					<label style="display:block">${escape(section === 'header' ? __('Header') : __('Message'))} ${escape(slot.placeholder)} <span class="text-danger" aria-hidden="true">*</span>
						<input type="text" class="form-control" data-wa-template-variable="${section}_${slot.index}" aria-required="true" autocomplete="off" value="${escape((template.autofill_values || {})[section + '_' + slot.index] || '')}" title="${escape(__('Suggested values can be edited before sending.'))}" placeholder="${escape(__('Enter a value'))}" />
					</label>
					<div class="text-muted" style="font-size:12px;white-space:pre-wrap">${escape(slot.context)}</div>
				</div>`).join('')}</fieldset>`;
		}).join('');
		return sections || `<div class="text-muted">${escape(__('This template has no variables to fill.'))}</div>`;
	}

	read_template_variables(dialog, template, section) {
		return this.template_variable_slots(template, section).map(slot =>
			String(dialog.$wrapper.find(`[data-wa-template-variable="${section}_${slot.index}"]`).val() || '').trim());
	}

	validate_template_variables(dialog, template) {
		const missing = [];
		let $first;
		for (const section of ['header', 'body']) {
			for (const slot of this.template_variable_slots(template, section)) {
				const $input = dialog.$wrapper.find(`[data-wa-template-variable="${section}_${slot.index}"]`);
				const empty = !String($input.val() || '').trim();
				$input.attr('aria-invalid', empty ? 'true' : 'false');
				if (empty) {
					missing.push((section === 'header' ? __('Header') : __('Message')) + ' ' + slot.placeholder);
					$first = $first || $input;
				}
			}
		}
		if (!missing.length) return true;
		dialog.$wrapper.find('[data-wa-template-variable-errors]').text(__('Fill all required variables:') + ' ' + missing.join(', ')).show();
		$first.trigger('focus');
		return false;
	}

	setup_template_image_preview(dialog, get_template) {
		const $preview = dialog.$wrapper.find('[data-wa-template-image-preview]');
		const $stage = $preview.find('[data-wa-template-image-stage]');
		const $status = $preview.find('[data-wa-template-image-status]');
		let object_url = null, selected_file = null, revision = 0, closed = false;
		const release = () => {
			if (object_url) URL.revokeObjectURL(object_url);
			object_url = null;
			selected_file = null;
		};
		const update = () => {
			if (closed) return;
			const current = ++revision;
			const template = get_template();
			const is_image = String(template.header_format || '').toUpperCase() === 'IMAGE';
			$preview.toggle(is_image);
			$stage.empty();
			$status.text('');
			if (!is_image) { release(); return; }
			const input = dialog.$wrapper.find('[data-wa-template-image]').get(0);
			const file = input && input.files && input.files[0];
			const custom_url = String((dialog.get_value && dialog.get_value('header_values')) || '').trim();
			$preview.find('[data-wa-template-image-reset]').toggle(!!file || !!custom_url);
			$preview.find('[data-wa-template-image-source]').text(file
				? __('Selected replacement:') + ' ' + file.name
				: custom_url ? __('Replacement image URL') : __('Approved template image'));
			let url;
			if (file) {
				if (!String(file.type || '').startsWith('image/')) {
					release();
					$status.text(__('Choose an image file for this template.'));
					return;
				}
				if (file !== selected_file) {
					release();
					try { object_url = URL.createObjectURL(file); selected_file = file; }
					catch (err) { $status.text(__('Could not preview this file. Choose another image.')); return; }
				}
				url = object_url;
			} else {
				release();
				url = custom_url || String(template.header_media_url || '').trim();
				if (!url) {
					$status.text(__('No approved image is available. Choose a replacement image or enter an image URL.'));
					return;
				}
				if (!/^https?:\/\/\S+$/i.test(url) && !/^\/(?:private\/)?files\/\S+$/.test(url)) {
					$status.text(__('Enter a valid public image URL beginning with https:// or http://.'));
					return;
				}
			}
			$status.text(__('Loading image preview...'));
			const $image = $('<img>', {
				alt: __('Template header image preview'), referrerpolicy: 'no-referrer',
				style: 'display:block;max-width:100%;max-height:300px;width:auto;height:auto;object-fit:contain;border-radius:8px;margin:8px 0;'
			});
			$image.one('load', () => {
				if (!closed && current === revision) $status.text('');
			}).one('error', () => {
				if (closed || current !== revision) return;
				$image.hide();
				$status.text(__('Image preview could not be loaded. Check the image URL or choose a replacement image.'));
			});
			$stage.append($image);
			$image.attr('src', url);
		};
		const reset = () => {
			revision++;
			release();
			dialog.$wrapper.find('[data-wa-template-image]').val('');
			const clearing = dialog.set_value('header_values', '');
			update();
			if (clearing && clearing.then) clearing.then(update);
		};
		dialog.$wrapper.on('change', '[data-wa-template-image]', update);
		dialog.$wrapper.on('input change', '[data-fieldname="header_values"] textarea, [data-fieldname="header_values"] input', update);
		dialog.$wrapper.on('click', '[data-wa-template-image-reset]', reset);
		dialog.$wrapper.on('hidden.bs.modal', () => { closed = true; revision++; release(); $stage.empty(); });
		return { update, reset };
	}

	show_workdesk_template_dialog($body, conversation, templates) {
		const options = templates.map((template, index) => {
			const label = template.display_name || template.name || __('Template');
			const language = template.language_code || 'en';
			return `<option value="${index}">${frappe.utils.escape_html(label)} (${frappe.utils.escape_html(language)})</option>`;
		}).join('');
		const dialog = new frappe.ui.Dialog({
			title: __('Send WhatsApp Template'),
			fields: [
				{
					fieldname: 'template_html',
					fieldtype: 'HTML',
					options: `
						<div class="vobiz-template-send">
							<label>${__('Template')}</label>
							<select class="form-control" data-wa-template-select>${options}</select>
							<p class="text-muted">${__("Known variables are autofilled. Review and edit them before sending; fill any blank values.")}</p><div data-wa-template-variables></div>
							<div class="text-muted" data-wa-template-progress></div>
							<div class="text-danger" role="alert" data-wa-template-variable-errors style="display:none"></div>
							<label style="margin-top:12px">${__('Preview')}</label>
							<div data-wa-template-image-preview style="display:none;border:1px solid #e5e7eb;border-radius:8px;padding:10px;margin-bottom:8px;">
								<div class="text-muted" data-wa-template-image-source></div>
								<div data-wa-template-image-stage></div>
								<div class="text-muted" role="status" data-wa-template-image-status></div>
								<button class="btn btn-default btn-xs" type="button" data-wa-template-image-reset style="display:none">${__('Use approved image')}</button>
							</div>
							<div class="vobiz-template-preview" data-wa-template-preview></div>
						</div>
					`
				},
				{
					fieldname: 'header_image',
					fieldtype: 'HTML',
					hidden: 1,
					options: `<label>${__('Header Image (optional replacement)')}</label><input type="file" class="form-control" data-wa-template-image accept="image/*" />`
				},
				{
					fieldname: 'header_values',
					fieldtype: 'Small Text',
					hidden: 1,
					label: __('Header Media URL'),
					description: __('Leave blank to use the approved template media, or enter a public media URL.')
				},
				{
					fieldname: 'followup_body',
					fieldtype: 'Small Text',
					label: __('Message After Template')
				}
			],
			primary_action_label: __('Send Template'),
			primary_action: async (values) => {
				const index = parseInt(dialog.$wrapper.find('[data-wa-template-select]').val(), 10) || 0;
				const template = templates[index] || {};
				if (!this.validate_template_variables(dialog, template)) return;
				const body_values = this.read_template_variables(dialog, template, 'body');
				const text_header_values = this.read_template_variables(dialog, template, 'header');
				dialog.get_primary_btn().prop('disabled', true).text(__('Sending...'));
				try {
					const media_header = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(template.header_format || '').toUpperCase());
					let header_values = media_header ? (values.header_values || '') : text_header_values;
					if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(template.header_format || '').toUpperCase()) && header_values) {
						header_values = [header_values.trim()];
					}
					if (String(template.header_format || '').toUpperCase() === 'IMAGE') {
						const input = dialog.$wrapper.find('[data-wa-template-image]').get(0);
						const file = input && input.files && input.files[0];
						if (file) {
							if (!String(file.type || '').startsWith('image/')) throw new Error(__('Choose an image file for this template.'));
							const upload = await this.upload_workdesk_whatsapp_file(
								conversation, file, true, $body.data('whatsapp-reference')
							);
							header_values = [upload.provider_file_url || upload.media_url];
						}
					}
					const response = await frappe.call({
						method: 'vobiz_click_to_call.api.console.send_whatsapp_template',
						args: {
							...$body.data('whatsapp-reference'),
							conversation,
							template_name: template.name,
							language_code: template.language_code,
							header_values,
							body_values,
							followup_body: values.followup_body || '',
							body_preview: this.render_template_text(template.body_preview || '', body_values),
							template_category: template.category || ''
						},
						type: 'POST'
					});
					const result = response.message || {};
					this.refresh_inline_whatsapp($body, conversation);
					if (!result.success || (result.result || {}).sent === false) {
						throw new Error((result.result || {}).error || __('Template could not be sent.'));
					}
					if (result.followup_error) frappe.msgprint({
						title: __('Template sent; follow-up not sent'), indicator: 'orange',
						message: frappe.utils.escape_html(result.followup_error)
					});
					dialog.hide();
				} catch (err) {
					frappe.msgprint({
						title: __('Send failed'),
						message: frappe.utils.escape_html((err && err.message) || __('Template could not be sent.')),
						indicator: 'red'
					});
				} finally {
					dialog.get_primary_btn().prop('disabled', false).text(__('Send Template'));
				}
			}
		});
		const image_preview = this.setup_template_image_preview(dialog, () => {
			const index = parseInt(dialog.$wrapper.find('[data-wa-template-select]').val(), 10) || 0;
			return templates[index] || {};
		});
		const update_preview = () => {
			const index = parseInt(dialog.$wrapper.find('[data-wa-template-select]').val(), 10) || 0;
			const template = templates[index] || {};
			const body_values = this.read_template_variables(dialog, template, 'body');
			const header_values = this.read_template_variables(dialog, template, 'header');
			const all_values = [...header_values, ...body_values];
			dialog.$wrapper.find('[data-wa-template-progress]').text(all_values.length
				? `${all_values.filter(Boolean).length} / ${all_values.length} ${__('required values filled')}` : '');
			dialog.$wrapper.find('[data-wa-template-variable-errors]').hide().text('');
			dialog.$wrapper.find('[data-wa-template-variable]').attr('aria-invalid', 'false');
			dialog.$wrapper.find('[data-wa-template-preview]').html(this.workdesk_template_preview_html({
				...template,
				header_preview: this.render_template_text(template.header_preview || '', header_values),
				body_preview: this.render_template_text(template.body_preview || '', body_values)
			}));
		};
		const select_template = () => {
			const index = parseInt(dialog.$wrapper.find('[data-wa-template-select]').val(), 10) || 0;
			const template = templates[index] || {};
			dialog.$wrapper.find('[data-wa-template-variables]').html(this.template_variable_fields_html(template));
			const header_format = String(template.header_format || '').toUpperCase();
			const media_header = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(header_format);
			dialog.set_df_property('header_image', 'hidden', header_format !== 'IMAGE');
			dialog.set_df_property('header_values', 'hidden', !media_header);
			dialog.set_df_property('header_values', 'label', __('Header Media URL'));
			dialog.set_df_property('header_values', 'description', media_header
				? __('Leave blank to use the approved template media, or enter a public media URL.')
				: __('One value per line, only if the template has header variables.'));
			image_preview.reset();
			update_preview();
		};
		dialog.show();
		dialog.$wrapper.on('change', '[data-wa-template-select]', select_template);
		dialog.$wrapper.on('input', '[data-wa-template-variable]', update_preview);
		select_template();
	}

	workdesk_template_preview_html(template) {
		const header = template.header_preview || '';
		const body = template.body_preview || '';
		const meta = [
			template.category,
			template.status,
			(template.body_variable_count ? `${template.body_variable_count} ${__('body values')}` : ''),
			(template.header_variable_count ? `${template.header_variable_count} ${__('header values')}` : '')
		].filter(Boolean).join(' • ');
		return `
			<div class="vobiz-template-card">
				${meta ? `<div class="vobiz-related-meta">${frappe.utils.escape_html(meta)}</div>` : ''}
				${header ? `<strong>${frappe.utils.escape_html(header)}</strong>` : ''}
				${body ? `<div>${frappe.utils.escape_html(body)}</div>` : `<div class="text-muted">${__('No preview available.')}</div>`}
			</div>
		`;
	}

	render_template_text(text, values_input) {
		const values = Array.isArray(values_input) ? values_input : String(values_input || '').split('\n');
		return String(text || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (placeholder, number) => {
			const value = values[Number(number) - 1];
			return value == null || !String(value).trim() ? placeholder : String(value).trim();
		});
	}

	upload_workdesk_whatsapp_file(conversation, file, kind, reference = {}) {
		const formData = new FormData();
		formData.append('conversation', conversation);
		formData.append('file', file);
		formData.append('kind', typeof kind === 'boolean' ? (kind ? 'image' : 'document') : kind);
		Object.entries(reference || {}).forEach(([key, value]) => {
			if (value) formData.append(key, value);
		});
		const method = 'vobiz_click_to_call.api.console.upload_whatsapp_media';

		return fetch(`/api/method/${method}`, {
			method: 'POST',
			headers: { 'X-Frappe-CSRF-Token': frappe.csrf_token },
			body: formData
		}).then(async (response) => {
			const data = await response.json();
			if (!response.ok) {
				throw new Error(this.whatsapp_upload_error(data));
			}
			return data;
		}).then((data) => {
			if (data.exc || (data.message && data.message.success === false)) {
				throw new Error(this.whatsapp_upload_error(data));
			}
			const upload = (data.message || {}).result || {};
			if (!(upload.provider_file_url || upload.media_url)) {
				throw new Error(__('Upload did not return a hosted media URL.'));
			}
			return upload;
		});
	}

	whatsapp_upload_error(data) {
		try {
			const messages = JSON.parse(data._server_messages || '[]');
			if (messages.length) {
				const first = typeof messages[0] === 'string' ? JSON.parse(messages[0]) : messages[0];
				if (first.message) return first.message;
			}
		} catch (e) {
			// Fall back to the API message when the server response is not structured.
		}
		return (data.message && data.message.message) || __('Upload failed.');
	}

	send_workdesk_whatsapp_media($body, conversation, payload) {
		if (!this.can_send_workdesk_whatsapp($body)) return Promise.reject(new Error(__('This chat is not ready to send another message.')));
		return frappe.call({
			method: 'vobiz_click_to_call.api.console.send_whatsapp_media',
			args: { ...$body.data('whatsapp-reference'), conversation, ...payload },
			type: 'POST'
		}).then((response) => {
			if (!response.message || !response.message.success) {
				throw new Error(((response.message || {}).result || {}).error || __('Media could not be sent.'));
			}
			this.refresh_inline_whatsapp($body, conversation);
		});
	}

	scroll_whatsapp_to_bottom($body) {
		const el = $body.find('[data-wa-chat-list]').get(0);
		if (el) el.scrollTop = el.scrollHeight;
	}

	workdesk_return_key() {
		return 'vobiz_agent_console:last_workdesk';
	}

	remember_workdesk_return(row) {
		if (!row || !row.doctype || !row.name) return;
		this.state.navigating_from_workdesk = true;
		try {
			localStorage.setItem(this.workdesk_return_key(), JSON.stringify({
				doctype: row.doctype,
				name: row.name
			}));
		} catch (e) {
			// localStorage may be unavailable in private contexts.
		}
	}

	clear_workdesk_return_state() {
		try {
			localStorage.removeItem(this.workdesk_return_key());
		} catch (e) {
			// ignore storage failures
		}
	}

	restore_workdesk_dialog() {
		if (this.state.restore_checked || this.state.restore_in_flight) return;
		this.state.restore_checked = true;

		let saved = null;
		try {
			saved = JSON.parse(localStorage.getItem(this.workdesk_return_key()) || 'null');
		} catch (e) {
			saved = null;
		}
		if (!saved || !saved.doctype || !saved.name) return;
		const saved_key = `${saved.doctype}::${saved.name}`;
		if (this.state.active_workdesk_key === saved_key) return;

		this.state.restore_in_flight = true;
		frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
			reference_doctype: saved.doctype,
			reference_name: saved.name
		}).then((r) => {
			const context = r.message || {};
			const row = this.state.queue.find((item) => item.doctype === saved.doctype && item.name === saved.name)
				|| context.reference
				|| { doctype: saved.doctype, name: saved.name, title: saved.name };
			this.state.selected = row;
			this.open_detail_dialog(row, context);
		}).catch(() => {
			this.clear_workdesk_return_state();
		}).always(() => {
			this.state.restore_in_flight = false;
		});
	}

	detail_summary_html(row, context) {
		const latest = (context.history || [])[0] || {};
		const guidance = (context.guidance || {}).script || [];
		return `
			<div class="vobiz-detail-head">
				<div>
					<h3>${frappe.utils.escape_html(row.title || row.name || '')}</h3>
					<div class="text-muted">${frappe.utils.escape_html(row.doctype || '')} • ${frappe.utils.escape_html(row.phone || '')}</div>
				</div>
			</div>
			<div class="vobiz-info-list">
				${this.info_row('fa-phone', __('Caller'), row.phone || __('No phone'))}
				${this.info_row('fa-user', __('Agent'), latest.user || frappe.session.user)}
				${this.info_row('fa-calendar', __('Date'), latest.creation ? frappe.datetime.str_to_user(latest.creation) : __('No previous call'))}
				${this.info_row('fa-clock-o', __('Duration'), latest.duration_label || '00:00')}
			</div>
			<hr>
			<ul class="vobiz-guidance-list">${guidance.map(line => `<li>${frappe.utils.escape_html(line)}</li>`).join('')}</ul>
		`;
	}

	call_history_latest_first(history) {
		return (history || []).slice().sort((a, b) => {
			const left = new Date(a.creation || 0).getTime() || 0;
			const right = new Date(b.creation || 0).getTime() || 0;
			return right - left;
		});
	}

	detail_transcript_html(history) {
		const rows = this.call_history_latest_first(history).filter(row => row.transcript_text || row.transcript_status || row.ai_summary);
		return rows.map(row => `
			<div class="vobiz-audio-card">
				<div><strong>${frappe.utils.escape_html(row.name)}</strong></div>
				<div class="text-muted">${frappe.datetime.str_to_user(row.creation)} • ${frappe.utils.escape_html(row.transcript_status || row.status || '')}</div>
				${row.ai_summary ? `<div><strong>${__('Summary')}</strong><div>${frappe.utils.escape_html(row.ai_summary)}</div></div>` : ''}
				${row.transcript_text ? `<div class="vobiz-transcript">${frappe.utils.escape_html(row.transcript_text)}</div>` : `<div class="text-muted">${frappe.utils.escape_html(row.transcript_error || row.transcript_status || __('No transcript yet'))}</div>`}
			</div>
		`).join('') || `<div class="text-muted">${__('No transcript available for this lead.')}</div>`;
	}

	detail_audio_html(history) {
		const calls = this.call_history_latest_first(history);
		const rows = calls.filter(row => row.recording_available || row.recording_download_url || row.recording_url
			|| (row.recording_status && (row.source_app !== 'twilio_call_hub' || row.recording_status !== 'Not Started')));
		if (!rows.length && calls.length && calls.every(row => row.source_app === 'twilio_call_hub' && (!row.recording_status || row.recording_status === 'Not Started'))) {
			return `<div class="text-muted">${__('No recording was requested for these Twilio calls.')}</div>`;
		}
		return `
			<div class="vobiz-audio-list">
				${rows.map(row => `
					<div class="vobiz-audio-card">
						<div><strong>${frappe.utils.escape_html(row.name)}</strong></div>
						<div class="text-muted">${frappe.datetime.str_to_user(row.creation)} • ${frappe.utils.escape_html(row.recording_status || row.status || '')} • ${frappe.utils.escape_html(this.recording_duration_label(row))}</div>
						${this.audio_player_html(row) || `<div class="text-muted">${__('No audio file yet')}</div>`}
					</div>
				`).join('') || `<div class="text-muted">${__('No recording available for this lead.')}</div>`}
			</div>
		`;
	}

	recording_duration_label(row) {
        const seconds = Number(row.recording_duration);
        return Number.isFinite(seconds) && seconds > 0 ? `${Math.round(seconds)}s` : __('Duration unavailable');
    }

	audio_player_html(row) {
		const url = row.recording_download_url || (row.name && row.recording_url ? `/api/method/vobiz_click_to_call.api.recording.stream?call_log=${encodeURIComponent(row.name)}` : '');
		if (!url) return '';
		return `<div class="vobiz-recording-player">
            <audio class="vobiz-recording-audio" controls controlsList="nodownload" preload="none"
                src="${frappe.utils.escape_html(url)}" style="width:100%; margin-top:8px;"></audio>
            <div class="text-muted small" data-role="recording-status" role="status" aria-live="polite"></div>
            <button type="button" class="btn btn-xs btn-default" data-role="retry-recording" hidden>${__('Retry playback')}</button>
        </div>`;
	}

	call_selected() {
		const row = this.state.selected;
		if (!row) {
			frappe.msgprint(__('Select a lead first.'));
			return;
		}
		this.start_call_for_row(row);
	}

	start_call_for_row(row, patientPhone = null) {
		if (this.state.external_calls_only) {
			frappe.show_alert(__('Vobiz calling is disabled for this agent.'));
			return Promise.resolve(null);
		}
		if (!row) return Promise.resolve();
		if (row.doctype === 'Patient' && !patientPhone) {
			return frappe.call({
				method: 'vobiz_click_to_call.api.call.get_patient_phone_choices',
				args: { patient: row.name },
				freeze: true,
				freeze_message: __('Checking Patient numbers...')
			}).then((r) => {
				const choices = r.message || [];
				if (choices.length > 1) {
					return this.select_patient_phone(row, choices);
				}
				return this.start_call_for_row(row, choices[0] || {
					fieldname: row.phone_field,
					number: row.phone
				});
			});
		}
		return frappe.call({
			method: 'vobiz_click_to_call.api.call.start_call',
			args: {
				reference_doctype: row.doctype,
				reference_name: row.name,
				phone_field: patientPhone ? patientPhone.fieldname : row.phone_field,
				phone_number: String(patientPhone ? patientPhone.fieldname : row.phone_field).startsWith('privacy:')
					? null : (patientPhone ? patientPhone.number : row.phone),
				patient_phone_selected: patientPhone ? 1 : 0,
                ndr_encounter: row.ndr_encounter || null
			},
			freeze: true,
			freeze_message: __('Starting call...')
		}).then((r) => {
			const message = r.message || {};
			if (message.call_log) {
				this.state.disposition_prompted_call_log = null;
				this.state.workdesk_live_call_log = message.call_log;
				this.state.workdesk_live_call = {
					name: message.call_log,
					status: message.status || __('Queued'),
					call_flow: message.call_flow || '',
					reference_doctype: row.doctype,
					reference_name: row.name,
					customer_number_display: row.phone || message.customer_number || '',
					agent_mobile_display: message.agent_mobile_display || ''
				};
				this.render_workdesk_live_call();
				this.update_workdesk_primary_action(row);
				this.refresh_workdesk_live_call();
			}
			if (message.confirmation_pending) {
				frappe.msgprint({
					title: __('Vobiz confirmation pending'),
					message: __(message.user_message || 'Vobiz response is delayed. The call may still start; please do not try again while we confirm it.'),
					indicator: 'orange'
				});
				this.load();
				return message;
			}
			frappe.show_alert({ message: __('Call started: {0}', [message.call_log || 'Vobiz']), indicator: 'green' });
			this.load();
			return message;
		});
	}

	select_patient_phone(row, choices) {
		return new Promise((resolve) => {
			let callStarted = false;
			const optionMap = {};
			const options = choices.map((choice) => {
				const option = `${choice.label}: ${choice.number}`;
				optionMap[option] = choice;
				return option;
			});
			const dialog = new frappe.ui.Dialog({
				title: __('Select Patient Number'),
				fields: [{
					fieldname: 'patient_number',
					fieldtype: 'Select',
					label: __('Number to call'),
					options,
					default: options[0] || '',
					reqd: 1
				}],
				primary_action_label: __('Start Call'),
				primary_action: (values) => {
					const selected = optionMap[values.patient_number];
					if (!selected) return;
					callStarted = true;
					dialog.hide();
					resolve(this.start_call_for_row(row, selected));
				}
			});
			dialog.$wrapper.on('hidden.bs.modal', () => {
				if (!callStarted) resolve(null);
			});
			dialog.show();
		});
	}

	toggle_auto_dial() {
		if ((this.state.auto_dial || {}).running) {
			this.stop_auto_dial();
			return;
		}
		this.start_auto_dial();
	}

	start_auto_dial() {
		if (this.state.external_calls_only) {
			frappe.show_alert(__('Vobiz calling is disabled for this agent.'));
			return;
		}
		const rows = this.selected_queue_rows();
		if (!rows.length) {
			frappe.msgprint(__('Select at least one lead to start auto dial.'));
			return;
		}
		if ((this.state.active_call || {}).name) {
			frappe.msgprint(__('Finish the active call before starting auto dial.'));
			return;
		}

		this.state.auto_dial = {
			running: true,
			in_flight: false,
			queue: rows,
			cursor: 0,
			results: [],
			events: [],
			current: null,
			awaiting_disposition: false,
			started_at: frappe.datetime.now_datetime(),
			stopped_at: null
		};
		this.add_auto_event(__('Auto dial started'), __('{0} leads queued.', [rows.length]), 'active');
		this.update_selected_count();
		this.render_auto_toggle();
		this.show_auto_call_dialog();
		this.run_next_auto_dial();
	}

	stop_auto_dial() {
		const session = this.state.auto_dial || {};
		const callLog = ((session.current || {}).call_log) || ((this.state.active_call || {}).name);
		session.running = false;
		session.in_flight = false;
		session.awaiting_disposition = false;
		session.stopped_at = frappe.datetime.now_datetime();
		this.state.auto_dial = session;
		this.add_auto_event(
			__('Auto dial stopped'),
			callLog ? __('Active auto dial call is being stopped.') : __('No active call was running.'),
			callLog ? 'active' : 'done'
		);
		this.update_selected_count();
		this.render_auto_toggle();
		this.hide_auto_call_dialog();
		if (callLog) {
			this.cancel_call_log(callLog).then(() => {
				frappe.show_alert({ message: __('Auto dial stopped and active call cleared.'), indicator: 'orange' });
			}).catch(() => {
				this.load();
				frappe.show_alert({ message: __('Auto dial stopped. Active call could not be cleared.'), indicator: 'red' });
			});
			return;
		}
		this.load();
		frappe.show_alert({ message: __('Auto dial stopped.'), indicator: 'orange' });
	}

	maybe_continue_auto_dial() {
		const session = this.state.auto_dial || {};
		if (!session.running || session.in_flight) return;
		if (session.awaiting_disposition) return;
		if (session.current && session.current.call_log) return;
		if ((this.state.active_call || {}).name) return;
		if (session.cursor >= session.queue.length) {
			session.running = false;
			session.stopped_at = session.stopped_at || frappe.datetime.now_datetime();
			this.state.auto_dial = session;
			this.add_auto_event(__('Auto dial completed'), __('All selected leads have been processed.'), 'done');
			this.update_selected_count();
			this.render_auto_toggle();
			this.hide_auto_call_dialog();
			return;
		}
		this.run_next_auto_dial();
	}

	run_next_auto_dial() {
		const session = this.state.auto_dial || {};
		if (!session.running || session.in_flight) return;
		const row = session.queue[session.cursor];
		if (!row) {
			this.maybe_continue_auto_dial();
			return;
		}

		session.cursor += 1;
		session.in_flight = true;
		session.current = {
			lead: row.name,
			title: row.title || row.name,
			phone: row.phone || '',
			status: __('Starting'),
			started_at: frappe.datetime.now_datetime()
		};
		this.state.auto_dial = session;
		this.state.selected = row;
		this.add_auto_event(__('Starting call'), `${row.name} • ${row.phone || __('No phone')}`, 'active');
		this.update_selected_count();
		this.show_auto_call_dialog();

		this.start_call_for_row(row).then((message) => {
			if (!message) {
				session.in_flight = false;
				session.current = null;
				this.state.auto_dial = session;
				this.stop_auto_dial();
				return;
			}
			session.current = {
				lead: row.name,
				title: row.title || row.name,
				phone: row.phone || '',
				call_log: message.call_log || '',
				status: message.status || __('Started'),
				started_at: frappe.datetime.now_datetime()
			};
			this.add_auto_event(__('Call request sent'), `${row.name} • ${message.call_log || __('No call log')}`, 'active');
			this.state.auto_dial = session;
			this.show_auto_call_dialog();
			this.refresh_auto_dial_current(true);
		}).catch((error) => {
			session.results.push({
				lead: row.name,
				title: row.title || row.name,
				phone: row.phone || '',
				call_log: '',
				status: __('Failed'),
				error: (error && error.message) || '',
				time: frappe.datetime.now_datetime()
			});
			session.in_flight = false;
			session.current = null;
			this.state.auto_dial = session;
			this.render_auto_call_dialog();
			this.add_auto_event(__('Call failed to start'), `${row.name} • ${(error && error.message) || ''}`, 'failed');
			this.maybe_continue_auto_dial();
		});
	}

	refresh_auto_dial_current(force) {
		const session = this.state.auto_dial || {};
		const current = session.current || {};
		if (!current.call_log || session.polling_current) return;
		const active = this.state.active_call || {};
		const terminal = ['Completed', 'Failed', 'Busy', 'No Answer', 'Cancelled', 'Canceled'];

		if (!force && active.name === current.call_log && !terminal.includes(active.status)) {
			current.status = active.status || current.status;
			session.current = current;
			this.state.auto_dial = session;
			this.render_auto_live();
			this.render_auto_call_dialog();
			return;
		}

		session.polling_current = true;
		this.state.auto_dial = session;
		frappe.call({
			method: 'vobiz_click_to_call.api.call.get_call_status',
			args: { call_log: current.call_log, sync_provider: 0 }
		}).then((r) => {
			const call = r.message || {};
			const latest = this.state.auto_dial || {};
			const latestCurrent = latest.current || {};
			if (!call.name || latestCurrent.call_log !== call.name) return;

			latestCurrent.status = call.status || latestCurrent.status;
			latestCurrent.call = call;
			latest.current = latestCurrent;
			latest.polling_current = false;
			this.state.auto_dial = latest;
			this.render_auto_call_dialog();

			if (terminal.includes(call.status)) {
				if (call.status === 'Provider Unconfirmed') {
					this.stop_auto_dial_after_unconfirmed(call);
				} else {
					this.finish_auto_dial_call(call);
				}
			} else {
				this.add_auto_event(__('Call update'), `${latestCurrent.lead} • ${call.status || __('Active')}`, 'active');
			}
		}).catch(() => {
			const latest = this.state.auto_dial || {};
			latest.polling_current = false;
			this.state.auto_dial = latest;
		}).always(() => {
			const latest = this.state.auto_dial || {};
			latest.polling_current = false;
			this.state.auto_dial = latest;
		});
	}

	stop_auto_dial_after_unconfirmed(call) {
		const session = this.state.auto_dial || {};
		const current = session.current || {};
		session.results = session.results || [];
		session.results.push({
			lead: current.lead,
			title: current.title,
			phone: current.phone,
			call_log: call.name,
			status: __('Provider Unconfirmed'),
			duration: this.call_duration_label(call),
			time: frappe.datetime.now_datetime()
		});
		session.current = null;
		session.in_flight = false;
		this.state.auto_dial = session;
		this.clear_tracked_live_call(call.name);
		this.stop_auto_dial();
		this.add_auto_event(
			__('Auto dial stopped'),
			__('Vobiz did not confirm the call. Check provider history before retrying.'),
			'failed'
		);
		frappe.msgprint({
			title: __('Vobiz confirmation required'),
			message: __('Auto dial was stopped. Check provider call history before retrying.'),
			indicator: 'orange'
		});
	}

	finish_auto_dial_call(call) {
		const session = this.state.auto_dial || {};
		const current = session.current || {};
		if (!current.call_log || current.call_log !== call.name) return;

		const outcome = this.auto_call_outcome(call);
		session.results.push({
			lead: current.lead,
			title: current.title,
			phone: current.phone,
			call_log: call.name,
			status: outcome.label,
			duration: this.call_duration_label(call),
			time: frappe.datetime.now_datetime()
		});
		session.current = null;
		session.in_flight = false;
		session.awaiting_disposition = true;
		this.state.auto_dial = session;
		this.state.active_call = { last_call: call };
		this.state.call_started_at = null;
		this.state.disposition_prompted_call_log = call.name;
		this.clear_tracked_live_call(call.name);
		this.stop_timer();
		this.add_auto_event(__('Waiting for disposition'), `${current.lead} • ${outcome.label}. ${__('Update status to continue.')}`, outcome.state);
		this.update_selected_count();
		this.render_auto_live();
		this.hide_auto_call_dialog();
		this.prompt_auto_dial_disposition(call, current);
	}

	prompt_auto_dial_disposition(call, current) {
		this.state.disposition_prompted_call_log = call.name;
		const row = (this.state.queue || []).find(item =>
			item.name === (call.reference_name || current.lead) &&
			(!call.reference_doctype || item.doctype === call.reference_doctype)
		) || this.state.selected || {
			doctype: call.reference_doctype,
			name: call.reference_name || current.lead,
			title: current.title || call.reference_name || current.lead,
			phone: current.phone || call.customer_number_display || ''
		};
		this.state.selected = row;

		const continue_after_disposition = () => this.complete_auto_dial_disposition(call.name);
		const dispositionOptions = {
			auto_dial: true,
			timeout_seconds: 60,
			timeout_status: 'Agent Not Available'
		};
		if (!row.doctype || !row.name) {
			this.open_post_call_disposition_dialog(call, row, continue_after_disposition, dispositionOptions);
			return;
		}

			frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
				reference_doctype: row.doctype || call.reference_doctype,
				reference_name: row.name || call.reference_name,
				lite: 1
		}).then((r) => {
			this.state.context = r.message || {};
			this.apply_context_dispositions(this.state.context);
			this.open_post_call_disposition_dialog(call, row, continue_after_disposition, Object.assign({}, dispositionOptions, {
				disposition_context_refreshed: true
			}));
		}).catch(() => {
			this.open_post_call_disposition_dialog(call, row, continue_after_disposition, dispositionOptions);
		});
	}

	complete_auto_dial_disposition(call_log) {
		const session = this.state.auto_dial || {};
		if (!session.awaiting_disposition) return;
		session.awaiting_disposition = false;
		this.state.auto_dial = session;
		this.add_auto_event(__('Disposition completed'), `${call_log || __('Call')} • ${__('Moving to next lead.')}`, 'done');
		this.update_selected_count();
		this.render_auto_live();
		setTimeout(() => this.maybe_continue_auto_dial(), 500);
	}

	auto_call_outcome(call) {
		if (['Completed', 'Connected'].includes(call.status)) {
			return { label: __('Completed'), state: 'done' };
		}

		const flow = call.call_flow || 'Customer First';
		const first = flow === 'Agent First' ? __('Agent') : __('Customer');
		const second = flow === 'Agent First' ? __('Customer') : __('Agent');
		const answeredFirst = Boolean(call.answer_time) || ['Agent Answered', 'Customer Answered', 'Agent Ringing'].includes(call.status);
		const party = answeredFirst ? second : first;
		const signal = this.normalized_call_signal(call);
		let text = __('{0} Call Failed', [party]);
		if (call.status === 'Busy' || signal.includes('busy')) {
			text = __('{0} Busy', [party]);
		} else if (
			call.status === 'Cancelled' ||
			call.status === 'Canceled' ||
			signal.includes('cancel') ||
			signal.includes('reject') ||
			signal.includes('decline') ||
			signal.includes('hangup')
		) {
			text = __('{0} Busy / Cut Call', [party]);
		} else if (call.status === 'No Answer' || signal.includes('no-answer') || signal.includes('timeout') || signal.includes('unanswered')) {
			text = __('{0} Not Responding', [party]);
		}
		return { label: text, state: 'failed' };
	}

	call_duration_label(call) {
		const seconds = parseInt(call.billsec || call.duration || 0, 10) || 0;
		if (!seconds) return '0s';
		const minutes = Math.floor(seconds / 60);
		const rest = seconds % 60;
		return minutes ? `${minutes}m ${rest}s` : `${rest}s`;
	}

	is_terminal_status(status) {
		return ['Completed', 'Failed', 'Busy', 'No Answer', 'Cancelled', 'Canceled'].includes(status || '');
	}

	clear_tracked_live_call(callLog) {
		if (!callLog || this.state.workdesk_live_call_log !== callLog) return;
		this.state.workdesk_live_call_log = null;
		this.state.workdesk_live_call = null;
	}

	open_auto_dial_report() {
		const session = this.state.auto_dial || {};
		const total = (session.queue || []).length;
		const completed = (session.results || []).length;
		const remaining = Math.max(0, total - completed);
		const dialog = new frappe.ui.Dialog({
			title: __('Auto Dial Report'),
			size: 'large',
			fields: [{ fieldname: 'report', fieldtype: 'HTML' }]
		});
		dialog.show();
		dialog.get_field('report').$wrapper.html(`
			<div class="vobiz-auto-report">
				<div class="vobiz-stats" style="grid-template-columns: repeat(4, minmax(0, 1fr));">
					<div class="vobiz-stat"><span>${__('Selected')}</span><strong>${total}</strong></div>
					<div class="vobiz-stat"><span>${__('Started')}</span><strong>${completed}</strong></div>
					<div class="vobiz-stat"><span>${__('Remaining')}</span><strong>${remaining}</strong></div>
					<div class="vobiz-stat"><span>${__('Status')}</span><strong>${session.running ? __('Running') : __('Stopped')}</strong></div>
				</div>
				<div class="vobiz-table-wrap">
					<table class="table table-sm vobiz-table">
						<thead>
							<tr>
								<th>${__('CRM Lead ID')}</th>
								<th>${__('Name')}</th>
								<th>${__('Phone')}</th>
								<th>${__('Call Log')}</th>
								<th>${__('Status')}</th>
								<th>${__('Talk Time')}</th>
								<th>${__('Time')}</th>
							</tr>
						</thead>
						<tbody>
							${(session.results || []).map(row => `
								<tr>
									<td><code>${frappe.utils.escape_html(row.lead || '')}</code></td>
									<td>${frappe.utils.escape_html(row.title || '')}</td>
									<td>${frappe.utils.escape_html(row.phone || '')}</td>
									<td>${row.call_log ? `<a href="/app/vobiz-call-log/${frappe.utils.escape_html(row.call_log)}">${frappe.utils.escape_html(row.call_log)}</a>` : ''}</td>
									<td>${frappe.utils.escape_html(row.status || '')}</td>
									<td>${frappe.utils.escape_html(row.duration || '0s')}</td>
									<td>${frappe.utils.escape_html(row.time || '')}</td>
								</tr>
							`).join('') || `<tr><td colspan="7" class="text-muted text-center">${__('No auto dial calls started yet.')}</td></tr>`}
						</tbody>
					</table>
				</div>
			</div>
		`);
	}

	cancel_call() {
		const active = this.state.active_call || {};
		if (!active.name) return;
		this.cancel_call_log(active.name);
	}

	cancel_call_log(call_log, row) {
		if (!call_log) return Promise.resolve();
		return frappe.call('vobiz_click_to_call.api.call.cancel_call', { call_log }).then(() => {
			return frappe.call({
				method: 'vobiz_click_to_call.api.call.get_call_status',
				args: { call_log, sync_provider: 0 }
			});
		}).then((r) => {
			const call = r.message || {};
			if (call.name !== call_log) return;
			if ((this.state.active_call || {}).name && this.state.active_call.name !== call_log) return;
			if (!this.is_terminal_status(call.status)) {
				frappe.show_alert({message: __('Waiting for provider termination confirmation.'), indicator: 'orange'});
				this.load();
				return;
			}
			if (this.state.workdesk_live_call_log === call_log) {
				this.clear_tracked_live_call(call_log);
			}
			this.state.active_call = { last_call: call };
			this.state.workdesk_live_call = null;
			this.render_workdesk_live_call();
			this.update_workdesk_primary_action(row || this.state.active_workdesk_row);
			const autoCallLog = (((this.state.auto_dial || {}).current || {}).call_log) || '';
			if (autoCallLog !== call_log) {
				this.maybe_prompt_workdesk_disposition(call);
			}
			frappe.show_alert({ message: __('Call stopped.'), indicator: 'orange' });
			this.load();
		});
	}

	maybe_prompt_workdesk_disposition(call) {
		if (!call || !call.name || !this.is_terminal_status(call.status)) return;
		if (call.status === 'Provider Unconfirmed') return;
		if (this.should_skip_post_call_disposition(call, this.state.active_workdesk_row || this.state.selected || {})) return;
		if (this.state.ai_disposition_enabled && !call.manual_disposition) return;
		if (this.state.disposition_prompted_call_log === call.name) return;
		if (this.state.active_disposition_call_log === call.name) return;
		const session = this.state.auto_dial || {};
		const autoCallLog = ((session.current || {}).call_log) || '';
		if (session.running && (session.awaiting_disposition || autoCallLog === call.name)) return;

		const selected = this.state.active_workdesk_row || this.state.selected || {};
		const row = (
			selected.doctype === call.reference_doctype && selected.name === call.reference_name
				? selected
				: (this.state.queue || []).find(item => item.doctype === call.reference_doctype && item.name === call.reference_name)
		) || {
			doctype: call.reference_doctype,
			name: call.reference_name,
			title: call.reference_title || call.reference_name,
			phone: call.customer_number_display || ''
		};
		if (!row.doctype || !row.name) return;

		this.state.disposition_prompted_call_log = call.name;
		setTimeout(() => this.open_post_call_disposition_dialog(call, row, null, {
			force_timer: true,
			timeout_seconds: 60,
			timeout_status: 'Agent Not Available'
		}), 150);
	}


    async check_pending_ndr_outcomes() {
        if (this.ndr_pending_check || this.ndr_outcome_dialog || this.disposition_call_in_progress?.()) return;
        this.ndr_pending_check = true;
        try {
            const r = await frappe.call({method: 'vobiz_click_to_call.api.ndr_outcomes.pending'});
            const pending = r.message || [];
            if (pending.length && !this.ndr_outcome_dialog && !this.disposition_call_in_progress?.()) {
                this.open_post_call_disposition_dialog({name: pending[0].name}, {}, null, {});
            }
        } finally { this.ndr_pending_check = false; }
    }

    show_ndr_outcome(call, context, on_done) {
        if (context.saved) { if (on_done) on_done(); return; }
        if (!context.terminal || this.ndr_outcome_dialog || this.disposition_call_in_progress?.()) return;
        const escape = frappe.utils.escape_html;
        const history = (context.history || []).map(h => '<div><strong>' + escape(h.tag) +
            '</strong> — ' + escape(h.agent) + ' — ' + escape(String(h.creation)) +
            '<p>' + escape(h.notes || '') + '</p></div>').join('');
        const dialog = new frappe.ui.Dialog({
            title: __('Save NDR Outcome'),
            fields: [
                {fieldtype: 'HTML', options: '<p><strong>' + escape(context.encounter) + '</strong><br>' +
                    __('Order ID') + ': ' + escape(context.order_id || '—') + ' · AWB: ' +
                    escape(context.awb || '—') + '</p>'},
                {fieldname: 'tag', label: __('NDR Tag'), fieldtype: 'Link', options: 'NDR Tag', get_query: () => ({filters: {enabled: 1}}), reqd: 1},
                {fieldname: 'notes', label: __('Note'), fieldtype: 'Small Text'},
                {fieldname: 'callback_at', label: __('Callback Scheduled At'), fieldtype: 'Datetime', depends_on: "eval:doc.tag === 'Callback'", description: __('Optional scheduled callback; separate from call end time')},

                {fieldname: 'follow_up_at', label: __('Follow-up At'), fieldtype: 'Datetime', default: context.follow_up_at, read_only: 1, description: __('Automatically recorded from call hangup')},
                {fieldtype: 'HTML', options: '<details><summary>' + __('Previous NDR interactions') + '</summary>' +
                    (history || __('No previous outcomes')) + '</details>'}
            ],
            primary_action_label: __('Save NDR Outcome'),
            primary_action: values => {
                dialog.get_primary_btn().prop('disabled', true);
                frappe.call({method: 'vobiz_click_to_call.api.ndr_outcomes.save', type: 'POST',
                    args: Object.assign({call_log: call.name}, values, {callback_at: values.tag === 'Callback' ? values.callback_at : null})})
                .then(() => {
                    dialog.hide();
                    frappe.show_alert({message: __('NDR outcome saved'), indicator: 'green'});
                    if (this.state.console_view === 'ndr') this.load_encounters();
                    if (on_done) on_done();
                }).always(() => dialog.get_primary_btn().prop('disabled', false));
            }
        });
        this.ndr_outcome_dialog = dialog;
        dialog.onhide = () => { this.ndr_outcome_dialog = null; };
        dialog.show();
    }

	open_post_call_disposition_dialog(call, row, on_done, options = {}) {
        if (!call || !call.name) return;
        if (!options.ndr_checked) {
            if (this.ndr_context_loading === call.name) return;
            this.ndr_context_loading = call.name;
            frappe.call({method: 'vobiz_click_to_call.api.ndr_outcomes.get_context', args: {call_log: call.name}})
                .then(r => {
                    const context = r.message || {};
                    if (context.ndr) this.show_ndr_outcome(call, context, on_done);
                    else this.open_post_call_disposition_dialog(call, row, on_done, Object.assign({}, options, {ndr_checked: true}));
                }).always(() => { this.ndr_context_loading = null; });
            return;
        }
		if (this.should_skip_post_call_disposition(call, row)) {
			this.state.active_disposition_call_log = null;
			this.state.disposition_prompted_call_log = call && call.name ? call.name : null;
			if (on_done) on_done();
			return;
		}
		if (this.state.active_disposition_call_log === call.name) return;
		if (!options.disposition_context_refreshed && (row.doctype || call.reference_doctype) && (row.name || call.reference_name)) {
			frappe.call('vobiz_click_to_call.api.console.get_reference_context', {
				reference_doctype: row.doctype || call.reference_doctype,
				reference_name: row.name || call.reference_name,
				lite: 1
			}).then((r) => {
				this.state.context = r.message || {};
				this.apply_context_dispositions(this.state.context);
			}).always(() => {
				this.open_post_call_disposition_dialog(call, row, on_done, Object.assign({}, options, {
					disposition_context_refreshed: true
				}));
			});
			return;
		}
		this.state.active_disposition_call_log = call.name;
		this.state.disposition_prompted_call_log = call.name;
		if (this.state.ai_disposition_enabled && !call.manual_disposition) {
			this.state.active_disposition_call_log = null;
			if (on_done) on_done();
			return;
		}
		if (call.disposition) {
			this.state.active_disposition_call_log = null;
			frappe.msgprint({
				title: __('Call Disposed'),
				indicator: 'green',
				message: `
					<div><strong>${__('Disposition')}</strong>: ${frappe.utils.escape_html(call.disposition)}</div>
					${call.ai_disposition ? `<div><strong>${__('AI Suggestion')}</strong>: ${frappe.utils.escape_html(call.ai_disposition)}${call.ai_confidence ? ` (${frappe.utils.escape_html(String(call.ai_confidence))})` : ''}</div>` : ''}
					${call.ai_summary ? `<hr><div>${frappe.utils.escape_html(call.ai_summary)}</div>` : ''}
					${call.disposition_notes ? `<hr><div>${frappe.utils.escape_html(call.disposition_notes)}</div>` : ''}
				`
			});
			if (on_done) on_done();
			return;
		}

		const leadContext = this.state.lead_disposition_context || {};
		const isPatientDisposition = this.is_patient_disposition_reference(call, row);
		const patientOptions = this.patient_followup_status_options();
		const shouldRefreshPatientOptions = isPatientDisposition
			&& !options.patient_followup_options_refreshed
			&& (patientOptions.length <= 1 || !patientOptions.includes('Agent Not Available'));
		if (shouldRefreshPatientOptions) {
			frappe.call('vobiz_click_to_call.api.disposition.get_patient_followup_status_options_api')
				.then((r) => {
					const refreshedOptions = r.message || [];
					if (refreshedOptions.length) {
						this.state.patient_followup_status_options = refreshedOptions;
					}
				})
				.always(() => {
					if (this.state.active_disposition_call_log === call.name) {
						this.state.active_disposition_call_log = null;
					}
					this.open_post_call_disposition_dialog(call, row, on_done, Object.assign({}, options, {
						patient_followup_options_refreshed: true
					}));
				});
			return;
		}
		const autoDialDisposition = Boolean(options.auto_dial);
		const timedDisposition = Boolean(options.auto_dial || options.force_timer);
		const timeoutStatus = options.timeout_status || 'Agent Not Available';
		const timeoutSeconds = parseInt(options.timeout_seconds, 10) || 60;
		const statusOptions = (leadContext.status_options || []).slice();
		const patientTimeoutStatus = this.patient_followup_status_options().includes(timeoutStatus) ? timeoutStatus : '';
		const leadTimeoutStatus = statusOptions.includes(timeoutStatus) ? timeoutStatus : '';
		const timedAutoSave = timedDisposition && (isPatientDisposition ? Boolean(patientTimeoutStatus) : Boolean(leadTimeoutStatus));
		const currentStatus = statusOptions.includes(leadContext.status || '') ? leadContext.status : '';
		const dispositionOptions = this.state.dispositions || [];
		const suggested = call.ai_disposition && dispositionOptions.includes(call.ai_disposition) ? call.ai_disposition : '';
		const notes = [call.ai_summary, call.ai_next_action].filter(Boolean).join('\n\n');
		let done = false;
		let autoSubmitting = false;
		let countdownSeconds = timeoutSeconds;
		let countdownTimer = null;
		const finish = () => {
			if (done) return;
			done = true;
			clearInterval(countdownTimer);
			if (this.state.active_disposition_call_log === call.name) {
				this.state.active_disposition_call_log = null;
			}
			if (on_done) on_done();
		};
		const saveDisposition = (values, isAutoSave = false) => {
			if (done || autoSubmitting) return;
			if (isPatientDisposition && !values.sr_followup_status) {
				frappe.msgprint(__('Select follow-up status.'));
				return;
			}
			if (!isPatientDisposition && statusOptions.length && !values.lead_status) {
				frappe.msgprint(__('Select status.'));
				return;
			}
			autoSubmitting = true;
			clearInterval(countdownTimer);
			dialog.get_primary_btn().prop('disabled', true).text(isAutoSave ? __('Auto Saving...') : __('Saving...'));
			frappe.call('vobiz_click_to_call.api.disposition.save_disposition', {
				call_log: call.name,
				lead_status: isPatientDisposition ? '' : values.lead_status,
				disposition: isPatientDisposition ? values.sr_followup_status : values.disposition,
				sr_followup_status: isPatientDisposition ? values.sr_followup_status : '',
				notes: values.notes
			}).then(() => {
				const savedStatus = isPatientDisposition ? values.sr_followup_status : values.lead_status;
				frappe.show_alert({
					message: isAutoSave
						? __('Disposition auto-saved as {0}', [savedStatus])
						: __('Disposition saved'),
					indicator: isAutoSave ? 'orange' : 'green'
				});
				dialog.hide();
				this.load();
			}).always(() => {
				autoSubmitting = false;
				dialog.get_primary_btn().prop('disabled', false).text(__('Save Disposition'));
			});
		};
		const dialog = new frappe.ui.Dialog({
			title: __('Complete Call Disposition'),
			static: true,
			fields: [
				{
					fieldname: 'call_info',
					fieldtype: 'HTML',
					options: `
						<div class="vobiz-workdesk-card">
							<div><strong>${frappe.utils.escape_html(row.title || row.name || call.reference_name || '')}</strong></div>
							<div class="text-muted" data-role="call-outcome">${frappe.utils.escape_html(call.status || '')}</div>
							${call.ai_disposition ? `<hr><div><strong>${__('AI Suggestion')}</strong>: ${frappe.utils.escape_html(call.ai_disposition)}${call.ai_confidence ? ` (${frappe.utils.escape_html(String(call.ai_confidence))})` : ''}</div>` : ''}
							${call.ai_summary ? `<div class="vobiz-related-meta">${frappe.utils.escape_html(call.ai_summary)}</div>` : ''}
						</div>
					`
				},
				{
					fieldname: 'auto_dial_timer',
					fieldtype: 'HTML',
					hidden: !timedDisposition,
					options: `
						<div class="alert alert-warning" style="margin-bottom: 12px;">
							<strong>${autoDialDisposition ? __('Auto Dial') : __('Call Disposition')}</strong>:
							${__('Submit disposition within')}
							<span data-role="auto-disposition-countdown">${timeoutSeconds}</span>
							${isPatientDisposition
								? (patientTimeoutStatus
									? __('seconds, otherwise Follow-up Status will be set automatically.')
									: __('seconds. Please select a Follow-up Status.'))
								: (leadTimeoutStatus
									? __('seconds, otherwise Status will be set automatically.')
									: __('seconds. Please select a Status.'))}
						</div>
					`
				},
				...(isPatientDisposition ? [{
					fieldname: 'sr_followup_status',
					fieldtype: 'Select',
					label: __('Follow-up Status'),
					options: [''].concat(this.patient_followup_status_options()).join('\n'),
					reqd: 1,
					default: row.sr_followup_status || ''
				}] : [{
					fieldname: 'lead_status',
					fieldtype: 'Select',
					label: __('Status'),
					options: [''].concat(statusOptions).join('\n'),
					reqd: 1,
					default: currentStatus
				},
				{
					fieldname: 'disposition',
					fieldtype: 'Select',
					label: __('Lead Disposition'),
					options: [''].concat(dispositionOptions).join('\n'),
					default: suggested
				}]),
				{
					fieldname: 'notes',
					fieldtype: 'Small Text',
					label: __('Notes'),
					default: notes
				}
				],
				primary_action_label: __('Save Disposition'),
				primary_action: (values) => {
					saveDisposition(values);
			}
		});
		dialog.$wrapper.on('hidden.bs.modal', finish);
		dialog.show();
		dialog.get_close_btn().hide();
		if (timedDisposition) {
			const $countdown = dialog.$wrapper.find('[data-role="auto-disposition-countdown"]');
			countdownTimer = setInterval(() => {
				countdownSeconds -= 1;
				$countdown.text(String(Math.max(0, countdownSeconds)));
				if (countdownSeconds <= 0) {
					if (timedAutoSave) {
						saveDisposition({
							lead_status: isPatientDisposition ? '' : leadTimeoutStatus,
							disposition: isPatientDisposition ? '' : dialog.get_value('disposition'),
							sr_followup_status: isPatientDisposition ? patientTimeoutStatus : '',
							notes: dialog.get_value('notes')
						}, true);
					} else {
						clearInterval(countdownTimer);
					}
				}
			}, 1000);
		}
		if (!isPatientDisposition && statusOptions.length) {
			dialog.fields_dict.lead_status.$input.on('change', () => {
				const leadStatus = dialog.get_value('lead_status');
				frappe.call({
					method: 'vobiz_click_to_call.api.disposition.get_lead_disposition_context_api',
					args: {
						reference_doctype: row.doctype || call.reference_doctype,
						reference_name: row.name || call.reference_name,
						lead_status: leadStatus
					}
				}).then((r) => {
					const context = r.message || {};
					const refreshedOptions = (context.options || []).map(item => item.name).filter(Boolean);
					const refreshedSuggestion = call.ai_disposition && refreshedOptions.includes(call.ai_disposition) ? call.ai_disposition : '';
					this.state.lead_disposition_context = context;
					this.state.dispositions = refreshedOptions;
					dialog.set_df_property('disposition', 'options', [''].concat(refreshedOptions).join('\n'));
					dialog.set_value('disposition', refreshedSuggestion);
					this.render_dispositions();
				});
			});
		}
	}

	should_skip_post_call_disposition(call, row = {}) {
		const doctype = (row && row.doctype) || (call && call.reference_doctype) || '';
		return ['Issue', 'Patient Encounter'].includes(doctype);
	}

	save_disposition() {
		const active = this.state.active_call || {};
		const leadStatus = this.page.main.find('[data-role="lead-status"]').val();
		const statusOptions = ((this.state.lead_disposition_context || {}).status_options || []);
		const disposition = this.page.main.find('[data-role="disposition"]').val();
		const notes = this.page.main.find('[data-role="notes"]').val();
		if (!active.name) {
			frappe.msgprint(__('No active call selected.'));
			return;
		}
		if (statusOptions.length && !leadStatus) {
			frappe.msgprint(__('Select status.'));
			return;
		}
		frappe.call('vobiz_click_to_call.api.disposition.save_disposition', {
			call_log: active.name,
			lead_status: leadStatus,
			disposition,
			notes
		}).then(() => {
			frappe.show_alert({ message: __('Disposition saved'), indicator: 'green' });
			this.page.main.find('[data-role="notes"]').val('');
			this.load();
		});
	}

	open_reference() {
		const active = this.state.active_call || {};
		const row = this.state.selected || {};
		const doctype = active.reference_doctype || row.doctype;
		const name = active.reference_name || row.name;
		if (doctype && name) {
			frappe.set_route('Form', doctype, name);
		}
	}
}

// Native media events do not bubble; capture once for either console owner.
(() => {
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    if (document.__vobizRecordingFeedback) return;
    document.__vobizRecordingFeedback = true;
    for (const type of ['loadstart', 'canplay', 'error']) {
        document.addEventListener(type, (event) => {
            const audio = event.target;
            if (!audio?.matches?.('audio.vobiz-recording-audio')) return;
            const wrapper = audio.closest('.vobiz-recording-player');
            const status = wrapper?.querySelector('[data-role="recording-status"]');
            const retry = wrapper?.querySelector('[data-role="retry-recording"]');
            if (!status || !retry) return;
            if (type === 'error') {
                status.textContent = __('Recording could not be played. Access may have changed or the recording is unavailable.');
                retry.hidden = false;
            } else {
                status.textContent = type === 'loadstart' ? __('Loading recording?') : '';
                retry.hidden = true;
            }
        }, true);
    }
    document.addEventListener('click', (event) => {
        const retry = event.target.closest?.('[data-role="retry-recording"]');
        if (!retry) return;
        const audio = retry.closest('.vobiz-recording-player')?.querySelector('audio');
        if (!audio) return;
        audio.load();
        audio.play().catch(() => {}); // The media error handler explains failures.
    });
})();
