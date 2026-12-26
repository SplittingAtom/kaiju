/*
 * Vendored from assistant-ui/tool-ui (KOBE-1116):
 * https://github.com/assistant-ui/tool-ui/blob/5ddabe9fd301f263efe01e06bf4f11ea6a705dd2/apps/www/components/tool-ui/approval-card/index.tsx
 * Changed for Kaiju: also exports the icon type of Kaiju's slots.
 *
 * MIT License
 *
 * Copyright (c) 2025 AgentbaseAI Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
export { ApprovalCard } from "./approval-card";
export {
  type SerializableApprovalCard,
  type ApprovalCardProps,
  type ApprovalDecision,
  type ApprovalIcon,
  type MetadataItem,
} from "./schema";
