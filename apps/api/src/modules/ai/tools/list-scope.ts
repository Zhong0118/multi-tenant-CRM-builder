import type { AssistantPageHint } from '@crm/contracts';
import { ApiException } from '../../../common/errors/api.exception';
import type { RecordListScope } from '../../records/record-list-query';

/** Keep the active list on the server side, outside the model's tool arguments. */
export function listScope(
  page: AssistantPageHint | undefined,
  input: { objectCode: string; viewId?: string },
): RecordListScope | undefined {
  const bound = page && !page.recordId && page.objectCode === input.objectCode;
  if (bound && input.viewId && input.viewId !== page.viewId)
    throw new ApiException('RECORD_FILTER_INVALID', 400);
  const viewId = bound ? page.viewId : input.viewId;
  if (bound && page.appliedList) {
    const { filterRule, ...options } = page.appliedList;
    return {
      viewId,
      applied: { ...options, filters: JSON.stringify(filterRule) },
    };
  }
  return viewId ? { viewId } : undefined;
}
