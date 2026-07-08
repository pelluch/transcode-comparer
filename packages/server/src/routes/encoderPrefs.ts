import type { FastifyInstance } from 'fastify';
import type { EncoderPrefs } from '@tc/shared';
import { getDisabledEncoders, setDisabledEncoders } from '../store/encoderPrefs.js';

export async function encoderPrefsRoutes(app: FastifyInstance) {
  app.get('/api/encoder-prefs', async (): Promise<EncoderPrefs> => ({
    disabled: getDisabledEncoders(),
  }));

  app.put<{ Body: EncoderPrefs }>('/api/encoder-prefs', async (req, reply) => {
    const disabled = req.body?.disabled;
    if (!Array.isArray(disabled)) {
      return reply.code(400).send({ error: 'disabled must be an array of encoder ids' });
    }
    return { disabled: setDisabledEncoders(disabled) };
  });
}
