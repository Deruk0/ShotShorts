'use strict';

const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d', { alpha: false });

window.renderSatisfyingFrames = ({ effect, width, height, start, end }) => {
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const images = [];
  for (let frame = start; frame < end; frame++) {
    window.SatisfyingEngine.draw(ctx, effect, frame);
    images.push(canvas.toDataURL('image/jpeg', 0.94).split(',')[1]);
  }
  return images;
};
