import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { User, Workspace, Membership, Assignment } from '../dist/models/index.js';

const uri = process.env.MODEL_SMOKE_DATABASE_URI;
if (!uri || !/^mongodb:\/\/(localhost|127\.0\.0\.1):\d+\/paperpilot_model_smoke$/.test(uri)) {
  throw new Error('Use only the dedicated loopback paperpilot_model_smoke database.');
}
await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
try {
  const user = await User.create({ name: 'Fixture Teacher', email: `fixture-${crypto.randomUUID()}@example.test`, passwordHash: 'fixture-only' });
  const workspace = await Workspace.create({ name: 'Fixture School', city: 'Test City', createdBy: user._id });
  await Membership.create({ workspaceId: workspace._id, userId: user._id, role: 'ADMIN' });
  const data = { workspaceId: workspace._id, createdBy: user._id, name: 'Fixture Assessment', subject: 'Science', grade: '8',
    dueDate: new Date('2030-01-01'), timeLimit: 30, questionGroups: [{ type: 'Short Questions', count: 1, marks: 2 }],
    difficultyPreference: 'mixed', bloomsLevel: 'Mixed', totalQuestions: 1, totalMarks: 2 };
  await assert.rejects(Assignment.create({ ...data, difficultyPreference: 'invalid' }),
    (error) => error instanceof mongoose.Error.ValidationError && error.errors.difficultyPreference?.kind === 'enum');
  const paper = await Assignment.create(data);
  assert.equal(paper.status, 'queued');
  assert.equal(paper.instructions, '');
  await Assignment.updateOne({ _id: paper._id, workspaceId: workspace._id }, { $set: { archivedAt: new Date() } });
  const saved = await Assignment.findOne({ _id: paper._id, workspaceId: workspace._id }).lean();
  assert.ok(saved.archivedAt instanceof Date);
  assert.equal(saved.difficultyPreference, 'mixed');
  assert.equal(await Assignment.countDocuments({ _id: paper._id, workspaceId: new mongoose.Types.ObjectId() }), 0);
  console.log('MongoDB model defaults, enum validation, owner lookup, and archive roundtrip passed.');
} finally {
  await mongoose.disconnect();
}
