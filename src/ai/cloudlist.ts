/**
 * The cloud services PhotoPane works with, in the order they are offered in (what a service is: CloudService in
 * ai/cloudservice.ts). One is taken out by deleting its file, and its import and its name here. Topaz Labs, which only
 * enlarges, stands apart: its requests are in ai/cloud.ts.
 */
import { inTauri } from './cloudservice';
import { recraft } from './recraft';
import { bria } from './bria';

export const CLOUD = { recraft, bria };
export type CloudId = keyof typeof CLOUD;
export const isCloud = (e: string): e is CloudId => Object.hasOwn(CLOUD, e);

export type Service = CloudId | 'topaz';
// (Topaz Labs refuses the requests of a page, before the browser sends the picture at all: the desktop app's only)
export const SERVICES: Record<Service, { name: string; web: boolean }> = { ...CLOUD, topaz: { name: 'Topaz Labs', web: false } };
export const isService = (e: string): e is Service => Object.hasOwn(SERVICES, e);
const usable = (s: Service) => SERVICES[s].web || inTauri();
/** The services that can be used here: in the browser, those that work in it. */
export const offered = () => (Object.keys(SERVICES) as Service[]).filter(usable);
export const cloudOffered = () => (Object.keys(CLOUD) as CloudId[]).filter(usable);
/** Those that cannot: in the browser, the ones that work in the desktop app only. */
export const desktopOnly = () => (Object.keys(SERVICES) as Service[]).filter(s => !usable(s));

/** Upscaling and Enhance Quality: local Real-ESRGAN, local RealPLKSR, or a service. */
export type UpscaleEngine = 'local' | 'localPhoto' | Service;
/** Background removal and Select Subject: the accurate local model (BiRefNet), the faster local one (IS-Net), or a service. */
export type SubjectEngine = 'local' | 'localFast' | CloudId;
/** The engines there are to choose from here; a remembered one that is not among them is not used. */
export const upscaleEngines = (): UpscaleEngine[] => ['local', 'localPhoto', ...offered()];
export const subjectEngines = (): SubjectEngine[] => ['local', 'localFast', ...cloudOffered()];
