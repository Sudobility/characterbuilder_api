import { Hono } from 'hono';
import { successResponse } from '@sudobility/types';
import { studioAction } from '@sudobility/characterbuilder_types';
import { z } from 'zod';
import { getEntityId } from '../middleware/auth';
import { validate } from './util';
import {
  enqueueStudio,
  studioImage,
  studioList,
  status,
} from '../services/studio';
import { imageUri } from '../services/composition';
const router = new Hono();
router.get('/', async (c) =>
  c.json(successResponse(await studioList(getEntityId(c))))
);
router.get('/jobs/:id', async (c) =>
  c.json(successResponse(await status(getEntityId(c), c.req.param('id'))))
);
router.get('/images/:id', async (c) =>
  c.json(
    successResponse(
      imageUri(await studioImage(getEntityId(c), c.req.param('id')))
    )
  )
);
router.post(
  '/',
  validate('json', z.object({ action: studioAction })),
  async (c) =>
    c.json(
      successResponse(
        await enqueueStudio(getEntityId(c), c.req.valid('json').action)
      ),
      202
    )
);
export default router;
