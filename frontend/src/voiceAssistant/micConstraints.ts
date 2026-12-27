/** Ограничения микрофона: как в OpenUltron — эхо, шум и автоусиление. */
export const MIC_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

export const MIC_GET_USER_MEDIA: MediaStreamConstraints = {
  audio: MIC_AUDIO_CONSTRAINTS,
};
