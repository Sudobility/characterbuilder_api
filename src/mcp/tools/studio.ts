import { studioAction, slotNames } from '@sudobility/characterbuilder_types';
import { z } from 'zod';
import { entityTool } from './helpers';
export const studioTools = [
  entityTool({
    name: 'list_studio',
    route: 'GET /api/v1/studio',
    description:
      'List wardrobe pieces, sets, outfits, named groups and configurations, eight-view sheets and studio jobs. Slots: ' +
      slotNames.join(', '),
    input: {},
  }),
  entityTool({
    name: 'studio_job',
    route: 'GET /api/v1/studio/jobs/:id',
    description:
      'Poll a wardrobe or sheet task for status, credit cost, progress and result entry ID.',
    input: { id: z.string().describe('Studio job ID') },
  }),
  entityTool({
    name: 'studio_image',
    route: 'GET /api/v1/studio/images/:id',
    description:
      'Fetch a preview thumb, reusable piece, mannequin preview, lineup or combined export as a PNG data URL.',
    input: {
      id: z.string().describe('Entry thumb ID or downloadable image ID'),
    },
  }),
  entityTool({
    name: 'studio_action',
    route: 'POST /api/v1/studio',
    description:
      'Submit one typed studio operation. Analyze a photo/theme then import the result. Repeat piece or analyze/import with draft and variation for batches. Keep selected drafts, archive unneeded ones. Use group members for ordering. Sheet without outfit creates close-ups; with outfit creates dressed views. Lineups require every matching sheet. Poll studio_job. Analysis, mannequin and each image cost one credit, eight for a complete sheet or up to eight for AI export. Other operations are free.',
    input: {
      action: studioAction.describe(
        'Studio action with op and the matching fields. Use source IDs for edits, ordered character IDs for lineup and normalized crown and floor for anchors.'
      ),
    },
  }),
];
