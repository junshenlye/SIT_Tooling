import { pageGet } from './collect.js';
import { XsiteError } from './config.js';

const PATH = '/d2l/api/lp/1.45/enrollments/myenrollments/';
const COURSE = 3; // Brightspace's org unit type for a course offering.
const MAX_PAGES = 50;

// Every page or an error: a partial list is never returned.
export async function readModules(page) {
  const get = pageGet(page);
  const modules = [];
  let bookmark = '';
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const query = new URLSearchParams({ orgUnitTypeId: COURSE, ...(bookmark && { bookmark }) });
    const { body } = await get(`${PATH}?${query}`);
    const paging = body?.PagingInfo;
    if (!paging || !Array.isArray(body.Items)) {
      throw new XsiteError('UNEXPECTED_RESPONSE', 'xSiTe did not return the module list.');
    }
    for (const { OrgUnit, Access } of body.Items) {
      modules.push({
        id: OrgUnit.Id,
        code: OrgUnit.Code ?? '',
        name: OrgUnit.Name,
        start: Access?.StartDate ?? null,
        end: Access?.EndDate ?? null,
        open: Boolean(Access?.IsActive && Access?.CanAccess),
      });
    }
    if (!paging.HasMoreItems) return modules;
    bookmark = paging.Bookmark;
  }
  throw new XsiteError('UNEXPECTED_RESPONSE', 'The module list did not end.');
}

export const isCurrent = (module, now = Date.now()) =>
  module.open && !(Date.parse(module.end) < now) && !(Date.parse(module.start) > now);
