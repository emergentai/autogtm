// A small OpenAPI description of the REST API, served at /api/v1/openapi.json.
const op = (summary, body) => ({ summary, ...(body ? { requestBody: { content: { 'application/json': { schema: { type: 'object', properties: body } } } } } : {}), responses: { 200: { description: 'OK' } } });
const s = { type: 'string' }, n = { type: 'number' };

export function openapi(baseUrl, version) {
  return {
    openapi: '3.1.0',
    info: { title: 'autogtm API', version, description: 'Every call needs Authorization: Bearer <AUTOGTM_API_KEY>. The same operations are available as MCP tools at /mcp.' },
    servers: [{ url: `${baseUrl}/api/v1` }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearer: [] }],
    paths: {
      '/account': {
        get: op('Company profile, sender, inboxes, totals and spend'),
        post: op('Research a website and create draft campaigns (may return a job id)', { website: s }),
        patch: op('Update sender details and the do-not-contact list', { name: s, title: s, company: s, postal_address: s, booking_url: s, timezone: s, start_hour: n, end_hour: n, blacklist_add: { type: 'array', items: s }, blacklist_remove: { type: 'array', items: s } }),
      },
      '/campaigns': { get: op('List campaigns'), post: op('Create a campaign', { name: s, segment: s, titles: s, geography: s, company_size: s, angle: s, daily_limit: n }) },
      '/campaigns/{id}': { get: op('A campaign with its leads and emails'), patch: op('Update targeting', { name: s, segment: s, titles: s, geography: s, company_size: s, angle: s, daily_limit: n, followup_days: { type: 'array', items: n }, auto_leads_per_day: n, auto_send: { type: 'boolean' } }) },
      '/campaigns/{id}/find-leads': { post: op('Research prospects (may return a job id)', { count: n }) },
      '/campaigns/{id}/write-emails': { post: op('Write emails for new leads (may return a job id)') },
      '/campaigns/{id}/start': { post: op('Start sending') },
      '/campaigns/{id}/pause': { post: op('Pause sending') },
      '/pause-all': { post: op('Pause every campaign') },
      '/results': { get: op('Totals and recent activity; ?campaign_id= for one campaign') },
      '/leads/{id}': { get: op('A lead with its emails and replies') },
      '/leads/{id}/exclude': { post: op('Exclude a lead') },
      '/emails/{id}': { patch: op('Edit a drafted email', { subject: s, body: s }) },
      '/replies': { get: op('Replies with triage; ?status=drafted|needs_review|sent|closed') },
      '/replies/{id}/send': { post: op('Send the drafted (or given) answer', { body: s }) },
      '/replies/{id}/dismiss': { post: op('Close a reply without answering') },
      '/blacklist': { get: op('The do-not-contact list') },
      '/jobs/{id}': { get: op('A background job') },
      '/tick': { post: op('Send due emails and check inboxes now') },
      '/domains': { get: op('MX, SPF, DKIM and DMARC checks for each sending domain') },
      '/autopilot': { post: op('Top up campaigns that have auto_leads_per_day set, now') },
    },
  };
}
