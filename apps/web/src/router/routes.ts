import type { RouteRecordRaw } from 'vue-router';

// Paths are relative to the router base `/ui/`.
// At ≥ 1024 px Upcoming and Activity are master-detail: a job opens as their nested child route
// in the right pane. On phones the parent page shows only the child while one is open.
const JobPage = () => import('../pages/JobPage.vue');
const JobFormPage = () => import('../pages/JobFormPage.vue');

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'layout',
    component: () => import('../layouts/MainLayout.vue'),
    children: [
      {
        path: '',
        name: 'upcoming',
        component: () => import('../pages/UpcomingPage.vue'),
        children: [{ path: 'jobs/:id', name: 'job', component: JobPage }],
      },
      { path: 'jobs/new', name: 'job-new', component: JobFormPage },
      // A request in plain words, which an agent turns into a job.
      { path: 'ask', name: 'ask', component: () => import('../pages/AskPage.vue') },
      { path: 'jobs/:id/edit', name: 'job-edit', component: JobFormPage },
      { path: 'calendar', name: 'calendar', component: () => import('../pages/CalendarPage.vue') },
      // A sibling of `calendar`, not a child: the Calendar page has no pane for it, so the job
      // opens as a page of its own and Back returns to the Calendar.
      { path: 'calendar/jobs/:id', name: 'calendar-job', component: JobPage },
      // A top-level sibling like `calendar-job`: a thread is too long for a pane, and Back returns
      // to wherever the run was opened from.
      {
        path: 'runs/:id/conversation',
        name: 'run-conversation',
        component: () => import('../pages/ConversationPage.vue'),
      },
      {
        path: 'activity',
        name: 'activity',
        component: () => import('../pages/ActivityPage.vue'),
        children: [{ path: 'jobs/:id', name: 'activity-job', component: JobPage }],
      },
      { path: 'settings', name: 'settings', component: () => import('../pages/SettingsPage.vue') },
    ],
  },
  {
    path: '/signed-out',
    name: 'signed-out',
    component: () => import('../pages/SignInPage.vue'),
  },
  { path: '/:catchAll(.*)*', redirect: '/' },
];

export default routes;
