/**
 * Database-backed app tests. Excluded from the default `vitest` run (see
 * vitest.config.ts) so CI and plain `bun test` never need — or touch — a
 * database, and in particular never the remote DB that `.env` DATABASE_URL
 * points at. This suite forces a LOCAL test database, creating it if needed,
 * and skips entirely when no local Postgres is reachable.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import sharp from 'sharp';

const TEST_DB = 'characterbuilder_apitest';
const LOCAL_PG = `postgres://localhost:${Number(process.env.CHARACTERBUILDER_TEST_PGPORT ?? 5432)}`;
const LOCAL = `${LOCAL_PG}/${TEST_DB}`;

let ready = false;

beforeAll(async () => {
  // Create the test DB (idempotent) via the maintenance connection.
  try {
    const admin = postgres(`${LOCAL_PG}/postgres`, { onnotice: () => {} });
    try {
      await admin`CREATE DATABASE ${admin.unsafe(TEST_DB)}`;
    } catch (e) {
      // 42P04 = duplicate_database — fine; anything else means no local PG.
      if ((e as { code?: string }).code !== '42P04') throw e;
    } finally {
      await admin.end({ timeout: 5 });
    }
    // Point the app at the local test DB BEFORE the db module connects, then
    // initialise the schema.
    process.env.DATABASE_URL = LOCAL;
    process.env.AUTH_TEST_MODE = '1';
    process.env.CREDIT_PRODUCTS = 'cb_credits_100:100';
    const { initDatabase } = await import('./db');
    await initDatabase();
    ready = true;
  } catch {
    ready = false; // No local Postgres — skip the suite rather than fail.
  }
});

afterAll(async () => {
  if (!ready) return;
  const { closeDatabase } = await import('./db');
  await closeDatabase();
});

const call = async (req: Request) => {
  const { app } = await import('./app');
  const res = await app.fetch(req);
  const body = await res.json().catch(() => null);
  return { status: res.status, body } as {
    status: number;
    body: Record<string, unknown> | null;
  };
};

describe('characterbuilder_api app (db)', () => {
  it('runs the wardrobe through the authenticated studio including refunds and a height group',async()=>{
 if(!ready)return
 const {studioProvider}=await import('./services/studio')

 const {grantDevCredits,getBalance}=await import('./services/credits')
 const {personalEntityId}=await import('./services/entities')
 const uid='dbt-studio-'+crypto.randomUUID()
 const api=async(path:string,body?:unknown,who=uid)=>call(new Request('http://t/api/v1/'+path,{
 method:body?'POST':'GET',headers:{authorization:'Bearer dev:'+who+':'+who+'@b.co','content-type':'application/json'},body:body?JSON.stringify(body):undefined}))
 await api('me')
 const entity=await personalEntityId(uid)
 await grantDevCredits(entity,100)
 const image=await sharp({create:{width:64,height:132,channels:3,background:'navy'}}).extend({top:12,bottom:12,left:12,right:12,background:'white'}).png().toBuffer()
 const gen=await import('./services/generation')
 const portrait=vi.spyOn(gen,'getImageBytes').mockResolvedValue({bytes:image,mimeType:'image/png'})
 const render=vi.spyOn(studioProvider,'render').mockResolvedValue(image)
 const analyze=vi.spyOn(studioProvider,'analyze').mockResolvedValue(['Swimwear','Necklace','Necklace'].map((slot,i)=>({slot,name:slot+i,description:'blue',tags:''})))
 type Job=import('@sudobility/characterbuilder_types').StudioJob
 type Data=import('@sudobility/characterbuilder_types').StudioData
 const list=async()=>((await api('studio')).body?.data as Data).entries
 const run=async(action:unknown,fail=false)=>{
 const r=await api('studio',{action})
 expect(r.status,JSON.stringify(r.body)).toBe(202)
 let j=r.body?.data as Job
 for(let i=0;i<300&&['pending','running'].includes(j.state);i++){
 await new Promise(r=>setTimeout(r,25))
 j=(await api('studio/jobs/'+j.id)).body?.data as Job
 }
 expect(j.state,j.error).toBe(fail?'failed':'done')
 return j
 }
 try{
 const analysis=(await run({op:'analyze',image:'data:image/png;base64,'+image.toString('base64')})).result
 const imported=(await run({op:'import',analysis})).result
 const entries=await list()
 expect(entries.find(e=>e.id===imported)?.items).toHaveLength(2)
 expect(entries.find(e=>e.kind==='set')?.items).toHaveLength(2)
 const swim=entries.find(e=>e.piece?.slot==='Swimwear')!
 const members:string[]=[],outfits:Record<string,string>={}
 for(const [height,lift] of [[180,2],[175,10]] as const){
 const c=(await api('characters',{name:'Actor '+height,height:{unit:'cm',value:height}})).body?.data as {id:string}
 members.push(c.id)
 const shoe=(await run({op:'piece',piece:{name:'Shoes',slot:'Shoes',tags:'',description:'',lift:{unit:'cm',value:lift}},generate:true})).result!
 const outfit=(await run({op:'outfit',name:'Look '+height,items:[swim.id,shoe]})).result!
 outfits[c.id]=outfit
 const a={op:'sheet',character:c.id,outfit,portrait:'fixture'}
 if(height===180){
 const before=(await getBalance(entity)).balance
 render.mockResolvedValueOnce(image).mockRejectedValueOnce(Error('temporary outage'))
 const failed=await run(a,true)
 expect(failed.spent).toBe(1)
 expect((await getBalance(entity)).balance).toBe(before-1)
 expect((await run({op:'retry',id:failed.id})).spent).toBe(7)
 }else await run(a)
 }
 const closeup=(await run({op:'sheet',character:members[0],portrait:'fixture'})).result!
 const changed=(await run({op:'sheet',character:members[0],replace:closeup,direction:'left'})).result!
 const savedSheets=await list()
 const oldViews=savedSheets.find(e=>e.id===closeup)!.views!
 const newViews=savedSheets.find(e=>e.id===changed)!.views!
 expect(Object.keys(oldViews).filter(d=>oldViews[d]!==newViews[d])).toEqual(['left'])
 expect((await api('studio/images/'+oldViews.front)).status).toBe(404)
 for(const method of ['standard','ai']){
 const job=await run({op:'export',sheet:changed,width:4096,method})
 expect(job.spent).toBe(method==='ai'?8:0)
 const exported=(await list()).find(e=>e.id===job.result)!
 const encoded=(await api('studio/images/'+exported.image)).body?.data as string
 expect(await sharp(Buffer.from(encoded.split(',')[1]!,'base64')).metadata()).toMatchObject({width:4096,height:2048})
 }
 const group=(await run({op:'group',name:'Cast',members,configurations:[{name:'Look',outfits}]})).result
 const result=await run({op:'lineup',group,configuration:'Look',width:4096,order:members.slice().reverse()})
 const saved=(await list()).find(e=>e.id===result.result)!
 expect(saved.members).toEqual(members.slice().reverse())
 const url='studio/images/'+saved.image
 expect((await api(url,undefined,uid+'-other')).status).toBe(404)
 const png=Buffer.from(String((await api(url)).body?.data).split(',')[1]!,'base64')
 expect((await sharp(png).metadata()).width).toBe(4096)
 expect(render.mock.calls.some(([p])=>p.includes('Wear ONLY'))).toBe(true)
 }finally{render.mockRestore();analyze.mockRestore();portrait.mockRestore()}
 },60000)


  it.each(['request override', 'legacy FaceSpec', 'attributes only'] as const)(
    'passes the %s hairstyle and hair-color attribute through the worker',
    async (source) => {
      if (!ready) return;
      const bytes = await sharp({
        create: { width: 16, height: 16, channels: 3, background: 'red' },
      }).png().toBuffer();
      const photo = 'data:image/png;base64,' + bytes.toString('base64');
      const render = vi.fn(async (
        _prompt: string, _reference?: string, _extras?: string[], _endpoint?: string, _guide?: string
      ) => ({ bytes, mimeType: 'image/png' }));
      const { setRenderImage, resetRenderImage } = await import('./services/jobs');
      setRenderImage(render);
      try {
        const headers = {
          'content-type': 'application/json',
          authorization: 'Bearer dev:dbt-hair-overrides:hair@example.test',
        };
        const explicit = source !== 'legacy FaceSpec';
        const attributesOnly = source === 'attributes only';
        const response = await call(new Request('http://t/api/v1/generate', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            spec: explicit
              ? {
                sex: 'female', hairStyle: 'blunt-bob', hairColor: 'blonde',
                hairStyleDetails: 'Straight chin-length blunt ends',
                facialAccessories: ['Large black frames', 'Gold hoops'],
              }
              : { sex: 'female', hairStyle: 'saudi-bridal-updo' },
            params: {
              ...(!attributesOnly && { lookalikeLevel: 'high' }),
              ...(explicit && { requestedHairstyle: 'center-part' }),
            },
            ...(!attributesOnly && { referenceImage: photo }),
            ...(explicit && { hairstyleReference: photo }),
          }),
        }));
        expect(response.status).toBe(200);
        const { id, params } = response.body?.data as { id: string; params: unknown };
        if (explicit) {
          expect(params).toMatchObject({ requestedHairstyle: 'center-part' });
        }
        await vi.waitFor(async () => {
          const poll = await call(new Request(`http://t/api/v1/generations/${id}`, { headers }));
          expect(poll.body?.data).toMatchObject({ status: 'succeeded' });
        }, { timeout: 5000 });
        const [prompt, reference, extras, , guide] = render.mock.calls[0]!;
        expect(prompt.startsWith('Required portrait pose:')).toBe(true);
        expect(prompt).toContain('the eyes on a level horizontal line');
        expect(prompt).toContain(
          explicit ? 'Explicit attribute overrides\nRequired hairstyle: Center part.'
            : 'Explicit attribute overrides\nRequired hairstyle: Saudi bridal updo.'
        );
        if (explicit) {
          expect(prompt).toContain('central scalp line aligned with the middle of the forehead');
          expect(prompt).toContain('selected hairstyle guide');
          expect(guide).toMatch(/^data:image\/jpeg;base64,/);
          expect(extras).toBeUndefined();
          const [red, green, blue] = await sharp(Buffer.from(guide!.split(',')[1]!, 'base64'))
            .toColourspace('srgb').raw().toBuffer();
          expect([red, green, blue]).toEqual([red, red, red]);
          expect(prompt).toContain(attributesOnly ? 'blonde hair' : '"hairColor":"blonde"');
          expect(prompt).not.toContain('Required hair color:');
        }
        expect(prompt).toContain('Remove eyeglasses of every kind');
        expect(prompt).toContain('the only visible garment is a plain, solid medium-gray crew-neck top');
        expect(prompt).toContain('bags, purses, backpacks, straps, lanyards');
        if (attributesOnly) {
          expect(reference).toBeUndefined();
          expect(prompt).not.toContain('Selected look-alike level');
        } else {
          expect(prompt).toContain('Replace its hairstyle');
          expect(reference).toMatch(/^data:image\/jpeg;base64,/);
        }
        expect(prompt).not.toMatch(/blunt-bob|chin-length blunt ends|Large black frames|Gold hoops/);
      } finally {
        resetRenderImage();
      }
    }
  );

  it.each(['uploaded photo', 'approved 3D head and photo'] as const)(
    'requires an upright portrait when using a %s to keep the hairstyle',
    async (source) => {
      if (!ready) return;
      const bytes = await sharp({
        create: { width: 16, height: 16, channels: 3, background: 'white' },
      }).png().toBuffer();
      const photo = 'data:image/png;base64,' + bytes.toString('base64');
      const render = vi.fn(async (_prompt: string) => ({ bytes, mimeType: 'image/png' }));
      const { setRenderImage, resetRenderImage } = await import('./services/jobs');
      setRenderImage(render);
      try {
        const headers = {
          'content-type': 'application/json',
          authorization: 'Bearer dev:dbt-upright-portrait:pose@example.test',
        };
        const headModel = source === 'approved 3D head and photo';
        const response = await call(new Request('http://t/api/v1/generate', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            params: { preservePhotoHairstyle: true, ...(headModel && { headModel: true }) },
            description: 'The reference shows a black jacket with a backpack and a shoulder strap.',
            referenceImage: photo,
            ...(headModel && { referenceImages: [photo] }),
          }),
        }));
        expect(response.status).toBe(200);
        const { id } = response.body?.data as { id: string };
        await vi.waitFor(async () => {
          const poll = await call(new Request(`http://t/api/v1/generations/${id}`, { headers }));
          expect(poll.body?.data).toMatchObject({ status: 'succeeded' });
        }, { timeout: 5000 });
        const [prompt] = render.mock.calls[0]!;
        expect(prompt.startsWith('Required portrait pose:')).toBe(true);
        expect(prompt).toContain('Correct any tilt, turn, or pitch in the reference head');
        expect(prompt).toContain(`Keep the exact hairstyle from the ${headModel ? 'second reference image' : 'reference image'}`);
        expect(prompt).toContain('Remove eyeglasses of every kind');
        expect(prompt.indexOf('Required wardrobe:')).toBeLessThan(prompt.indexOf('black jacket'));
        expect(prompt).toContain('Crop above the waist to show only that top.');
        if (headModel) expect(prompt).toContain('Preserve its facial proportions');
      } finally {
        resetRenderImage();
      }
    }
  );

  it('persists the chosen hairstyle and editable 3D head controls', async () => {
    if (!ready) return;
    const headers = {
      'content-type': 'application/json',
      authorization: 'Bearer dev:dbt-head:head@b.co',
    };
    const spec = {
      hairStyle: 'fulani-braids',
      head3d: { version: '7.8.0', values: { cheekFill: 0.35, eyeSizeBias: -0.12 },
        flags: { hair: false }, seed: 42 },
    };
    const created = await call(new Request('http://t/api/v1/characters', {
      method: 'POST', headers, body: JSON.stringify({ height: { unit: 'cm', value: 170 }, name: '3D head test', spec }),
    }));
    expect(created.status).toBe(201);
    const { id } = created.body?.data as { id: string };
    const loaded = await call(new Request(`http://t/api/v1/characters/${id}`, { headers }));
    expect(loaded.status).toBe(200);
    expect((loaded.body?.data as { spec: unknown }).spec).toEqual(spec);
    expect(loaded.body?.data).toMatchObject({ height: { unit: 'cm', value: 170 } });
    const height = { unit: 'in', value: 67.25 };
    const edited = await call(new Request(`http://t/api/v1/characters/${id}`, {
      method: 'PATCH', headers, body: JSON.stringify({ height }),
    }));
    expect(edited.body?.data).toMatchObject({ height, spec });
  });

  it('rejects a schema-invalid /generate with 400', async () => {
    if (!ready) return;
    const r = await call(
      new Request('http://t/api/v1/generate', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer dev:dbt-u1:a@b.co',
        },
        body: JSON.stringify({ params: { count: 99 } }), // count is 1..10
      })
    );
    expect(r.status).toBe(400);
    expect(r.body?.error).toBe('Invalid request');
  });

  it('returns trait distributions for demographics', async () => {
    if (!ready) return;
    const r = await call(
      new Request('http://t/api/v1/distributions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer dev:dbt-u1:a@b.co',
        },
        body: JSON.stringify({ ancestry: 'east-asian', sex: 'female' }),
      })
    );
    expect(r.status).toBe(200);
    const data = (r.body as { data?: { distributions?: Record<string, unknown> } })
      .data;
    expect(data?.distributions?.hairTexture).toBeTruthy();
  });

  it('scopes characters to the entity and backfills legacy rows', async () => {
    if (!ready) return;
    const { getClient } = await import('./db');
    const sql = getClient();
    await sql`INSERT INTO users(id,email) VALUES ('dbt-legacy','leg@x.co') ON CONFLICT (id) DO NOTHING`;
    await sql`INSERT INTO characters(id,user_id,name,spec) VALUES ('dbt-legChar','dbt-legacy','Bob','{}'::jsonb) ON CONFLICT (id) DO NOTHING`;
    const r = await call(
      new Request('http://t/api/v1/characters', {
        headers: { authorization: 'Bearer dev:dbt-legacy:leg@x.co' },
      })
    );
    expect(r.status).toBe(200);
    const names = ((r.body as { data?: { name: string }[] }).data ?? []).map(
      (ch) => ch.name
    );
    expect(names).toContain('Bob');
    const [row] = await sql`SELECT entity_id FROM characters WHERE id='dbt-legChar'`;
    expect(row.entity_id).toBeTruthy(); // backfilled to the personal entity
  });

  // --- Entity API-key authentication (music_api parity, cbuilder_ prefix) ---

  const mintKey = async () => {
    const { entityHelpers, upsertEntityUser } = await import('./services/entities');
    await upsertEntityUser('dbt-keyuser', 'key@x.co');
    const entity = await entityHelpers.entity.getOrCreatePersonalEntity(
      'dbt-keyuser',
      'key@x.co'
    );
    const created = await entityHelpers.apiKeys!.createKey(
      entity.id,
      'dbt-keyuser',
      'ci'
    );
    return { entityId: entity.id, key: created.key };
  };

  it('authenticates an entity API key on a product endpoint', async () => {
    if (!ready) return;
    const { key } = await mintKey();
    expect(key.startsWith('cbuilder_')).toBe(true);
    const r = await call(
      new Request('http://t/api/v1/characters', {
        headers: { authorization: `Bearer ${key}` },
      })
    );
    expect(r.status).toBe(200); // the key reaches the entity-scoped product route
  });

  it('refuses an API key on account paths and credits', async () => {
    if (!ready) return;
    const { key } = await mintKey();
    for (const path of ['/api/v1/entities', '/api/v1/me', '/api/v1/consumables/balance']) {
      const r = await call(
        new Request(`http://t${path}`, {
          headers: { authorization: `Bearer ${key}` },
        })
      );
      expect(r.status).toBe(403);
    }
  });

  it('rejects an X-Entity-Id that does not match the key', async () => {
    if (!ready) return;
    const { key } = await mintKey();
    const r = await call(
      new Request('http://t/api/v1/characters', {
        headers: {
          authorization: `Bearer ${key}`,
          'X-Entity-Id': '00000000-0000-0000-0000-000000000000',
        },
      })
    );
    expect(r.status).toBe(403);
  });

  it('answers 401 to an unknown cbuilder_ token', async () => {
    if (!ready) return;
    const r = await call(
      new Request('http://t/api/v1/characters', {
        headers: { authorization: 'Bearer cbuilder_deadbeef_not_a_real_key' },
      })
    );
    expect(r.status).toBe(401); // falls through to the normal bearer path
  });
});
