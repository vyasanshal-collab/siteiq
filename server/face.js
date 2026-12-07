// Face recognition providers.
//  - aws:  Amazon Rekognition (collection + SearchFacesByImage). Use in production.
//  - mock: for development and automated tests only. Never verifies a real face.
const crypto = require('crypto');

class FaceError extends Error { constructor(code, message) { super(message); this.code = code; } }

function awsProvider(cfg) {
  const R = require('@aws-sdk/client-rekognition');
  const client = new R.RekognitionClient({ region: cfg.region });
  let ready = false;
  async function ensureCollection() {
    if (ready) return;
    try { await client.send(new R.CreateCollectionCommand({ CollectionId: cfg.collection })); }
    catch (e) { if (e.name !== 'ResourceAlreadyExistsException') throw e; }
    ready = true;
  }
  return {
    name: 'aws',
    async enrol({ workerId, image }) {
      await ensureCollection();
      const r = await client.send(new R.IndexFacesCommand({
        CollectionId: cfg.collection, Image: { Bytes: image }, ExternalImageId: `w${workerId}`,
        MaxFaces: 1, QualityFilter: 'HIGH', DetectionAttributes: [],
      }));
      if (!r.FaceRecords || r.FaceRecords.length !== 1) {
        const reasons = (r.UnindexedFaces || []).flatMap(f => f.Reasons || []);
        if (reasons.includes('EXCEEDS_MAX_FACES')) throw new FaceError('many_faces', 'More than one face in the photo. Take a photo of the worker alone.');
        throw new FaceError('no_face', 'No clear face found. Take the photo in good light, face straight to the camera.');
      }
      if ((r.UnindexedFaces || []).length) {
        // A second face was in the frame: remove what was indexed and ask again.
        await client.send(new R.DeleteFacesCommand({ CollectionId: cfg.collection, FaceIds: [r.FaceRecords[0].Face.FaceId] }));
        throw new FaceError('many_faces', 'More than one face in the photo. Take a photo of the worker alone.');
      }
      return { faceId: r.FaceRecords[0].Face.FaceId };
    },
    async verify({ workerId, faceId, image }) {
      await ensureCollection();
      let r;
      try {
        r = await client.send(new R.SearchFacesByImageCommand({
          CollectionId: cfg.collection, Image: { Bytes: image }, MaxFaces: 5,
          FaceMatchThreshold: Math.min(cfg.threshold, 80), QualityFilter: 'MEDIUM',
        }));
      } catch (e) {
        if (e.name === 'InvalidParameterException') return { match: false, similarity: 0, reason: 'no_face' };
        throw e;
      }
      const matches = r.FaceMatches || [];
      const own = matches.find(m => m.Face && m.Face.FaceId === faceId);
      const top = matches[0];
      if (own && own.Similarity >= cfg.threshold) return { match: true, similarity: own.Similarity };
      if (top && top.Face && top.Face.ExternalImageId && top.Face.ExternalImageId !== `w${workerId}` && top.Similarity >= cfg.threshold) {
        return { match: false, similarity: top.Similarity, reason: 'other_worker', otherWorkerId: Number(String(top.Face.ExternalImageId).slice(1)) || null };
      }
      return { match: false, similarity: own ? own.Similarity : (top ? top.Similarity : 0), reason: 'no_match' };
    },
    async remove(faceId) {
      if (!faceId) return;
      await ensureCollection();
      await client.send(new R.DeleteFacesCommand({ CollectionId: cfg.collection, FaceIds: [faceId] }));
    },
  };
}

function mockProvider(cfg) {
  // faceId carries a hash of the enrolment image so no state is needed.
  const sha = b => crypto.createHash('sha256').update(b).digest('hex').slice(0, 32);
  return {
    name: 'mock',
    async enrol({ image }) {
      if (!image || image.length < 100) throw new FaceError('no_face', 'No clear face found.');
      return { faceId: 'mock-' + sha(image) };
    },
    async verify({ faceId, image }) {
      if (!image || image.length < 100) return { match: false, similarity: 0, reason: 'no_face' };
      if (cfg.mockMode === 'exact') {
        const ok = faceId === 'mock-' + sha(image);
        return ok ? { match: true, similarity: 99.9 } : { match: false, similarity: 41.2, reason: 'no_match' };
      }
      return { match: true, similarity: 99.0 }; // 'accept' mode: demo only
    },
    async remove() {},
  };
}

function createFaceProvider(cfg) {
  if (cfg.provider === 'aws') return awsProvider(cfg);
  if (cfg.provider === 'mock') return mockProvider(cfg);
  throw new Error(`Unknown FACE_PROVIDER "${cfg.provider}"`);
}

module.exports = { createFaceProvider, FaceError };
