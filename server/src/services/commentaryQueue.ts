import { Ball } from '../models/Ball.js';
import { generateBallCommentary, type BallForCommentary } from './geminiService.js';

export type CommentaryReadyHandler = (event: {
  matchId: string;
  seq: number;
  commentary: string;
  status: 'ready' | 'failed';
}) => void;

export function enqueueBallCommentary(
  ball: BallForCommentary,
  onReady?: CommentaryReadyHandler
): void {
  // Deliberately detached via setImmediate so AI generation never blocks ball persistence or live feed
  setImmediate(() => {
    void processBallCommentary(ball, onReady);
  });
}

async function processBallCommentary(
  ball: BallForCommentary,
  onReady?: CommentaryReadyHandler
): Promise<void> {
  try {
    const result = await generateBallCommentary(ball);
    await Ball.updateOne(
      { matchId: ball.matchId, seq: ball.seq },
      { $set: { commentary: result.text, commentaryStatus: 'ready' } }
    );
    onReady?.({
      matchId: ball.matchId,
      seq: ball.seq,
      commentary: result.text,
      status: 'ready',
    });
  } catch (err) {
    console.error(`Async commentary failed for ${ball.matchId} seq=${ball.seq}:`, err);
    await Ball.updateOne(
      { matchId: ball.matchId, seq: ball.seq },
      { $set: { commentaryStatus: 'failed' } }
    ).catch(() => {});
    onReady?.({
      matchId: ball.matchId,
      seq: ball.seq,
      commentary: '',
      status: 'failed',
    });
  }
}
