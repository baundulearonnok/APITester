import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { Draggable } from 'gsap/Draggable';
import { Flip } from 'gsap/Flip';
import { ScrollToPlugin } from 'gsap/ScrollToPlugin';

let registered = false;

export function ensureGsapRegistered(): void {
  if (registered) return;
  gsap.registerPlugin(useGSAP, Flip, ScrollToPlugin, Draggable);
  gsap.defaults({
    ease: 'power2.out',
    duration: 0.24,
  });
  registered = true;
}

ensureGsapRegistered();

export { gsap, useGSAP, Flip, ScrollToPlugin, Draggable };
