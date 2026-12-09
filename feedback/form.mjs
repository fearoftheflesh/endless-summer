import { feedbackEndpoint } from './config.mjs';
import { categories, checkReport } from './moderation.mjs';

const form = document.querySelector('#project-feedback');
const status = document.querySelector('#feedback-status');
const button = form.querySelector('button');
const platform = form.elements.platform;
const messageLimit = form.elements.message.maxLength;
const hints = {
  bug: 'Include the day, location, and what happened. For text errors, quote the line.',
  feedback: 'What would you change in the patch or guide?',
  qc: 'Tell us which route or device you can test and how we can reach you.',
};
const errors = {
  invalid: 'Choose a report type and enter a message.',
  length: 'Write between 10 and 1,500 characters.',
  language: 'Please rephrase the flagged language before sending.',
  rate: 'Too many attempts. Try again in an hour.',
  banned: 'Submissions from this address are suspended for 24 hours.',
};

function platformLine() {
  return platform.value.trim() ? 'Platform: ' + platform.value.trim() + '\n\n' : '';
}

function updateLength() {
  form.elements.message.maxLength = messageLimit - platformLine().length;
}

function showHint() {
  platform.required = form.elements.category.value === 'bug';
  document.querySelector('#platform-requirement').textContent = platform.required ? '(required)' : '(optional)';
  updateLength();
  document.querySelector('#feedback-hint').textContent = hints[form.elements.category.value];
}
showHint();
platform.addEventListener('input', updateLength);
form.elements.category.addEventListener('change', showHint);
if (feedbackEndpoint) {
  button.textContent = 'Send feedback';
  document.querySelector('#feedback-destination').textContent =
    'Your message goes to the project’s Discord channel. No ROM or save file is sent.';
}
form.hidden = false;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const category = form.elements.category.value;
  const message = form.elements.message.value.trim();
  if (platform.required && !platform.value.trim()) {
    status.textContent = 'Enter your console or emulator, or choose “Not sure.”';
    platform.focus();
    return;
  }
  const body = platformLine() + message;
  const error = checkReport(category, message) || checkReport(category, body);
  if (error) {
    status.textContent = error === 'length' ? 'Write between 10 and ' + form.elements.message.maxLength + ' characters.' : errors[error];
    return;
  }
  if (!feedbackEndpoint) {
    const issue = new URL('https://github.com/fearoftheflesh/endless-summer/issues/new');
    issue.searchParams.set(
      'title',
      categories[category] + ' — ' + message.split('\n')[0].slice(0, 65),
    );
    issue.searchParams.set('body', body);
    location.assign(issue.href);
    return;
  }
  button.disabled = true;
  try {
    const response = await fetch(feedbackEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, message: body }),
    });
    const result = await response.json();
    if (!response.ok || result.sent !== true)
      throw Error(errors[result.error] || 'Delivery failed. Your draft is still here.');
    form.reset();
    showHint();
    status.textContent = 'Message delivered. Thank you.';
  } catch (error) {
    status.textContent =
      error instanceof TypeError ? 'Connection failed. Your draft is still here.' : error.message;
  } finally {
    button.disabled = false;
  }
});
