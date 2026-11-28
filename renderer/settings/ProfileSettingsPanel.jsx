// Copyright (c) 2026 VeilAssist. Profile settings — modes, personal background, and skills.

import React, { memo } from 'react'
import { LayoutTemplate, Sparkles } from './icons'
import { SettingsCollapsible, SettingsPage } from './SettingsComponents'
import ProfileModesPanel from './ProfileModesPanel'
import InterviewResumesSection from './InterviewResumesSection'
import { GeneralPurposeSection, MeetingMaterialsSection } from './ModeMaterialsSection'
import PersonalBackgroundSection from './PersonalBackgroundSection'
import SkillsSettingsPanel from './SkillsSettingsPanel'

// memo: App passes one stable `profilePanel` object, so this page only re-renders when its own data changes.
function ProfileSettingsPanel({ profilePanel = {} }) {
  const panel = profilePanel
  const modeId = panel.activeContextPromptId
  const interview = modeId === 'mode-interview'
  const meetingLike =
    modeId === 'mode-meeting' ||
    modeId === 'mode-sales' ||
    modeId === 'mode-recruiting' ||
    modeId === 'mode-lecture'
  const general = modeId === 'mode-general'

  return (
    <SettingsPage
      title="Profile"
      description="Interview uses a resume. Meeting, Sales, Recruiting, and Lecture use a prompt and documents. Skills and job description sit here too."
    >
      <div data-settings-anchor="personal-background">
        <PersonalBackgroundSection
          resumeContext={panel.resumeContext}
          jdContext={panel.jdContext}
          resumeSourceName={panel.resumeSourceName}
          profileDocBusy={panel.profileDocBusy}
          profileSaveStatus={panel.profileSaveStatus}
          onResumeChange={panel.onResumeChange}
          onResumeBlur={panel.onResumeBlur}
          onJdChange={panel.onJdChange}
          onJdBlur={panel.onJdBlur}
          onUploadResume={panel.onUploadPersonalResume}
          onUploadJd={panel.onUploadJd}
          onClearResume={panel.onClearPersonalResume}
          onClearJd={panel.onClearJd}
        />
      </div>

      <SettingsCollapsible
        title="Skills"
        description="Custom /skill instructions for the overlay. Type / in the input to pick one."
        icon={Sparkles}
        defaultOpen={false}
      >
        <div data-settings-anchor="skills" className="px-1 pb-1">
          <SkillsSettingsPanel embedded />
        </div>
      </SettingsCollapsible>

      <SettingsCollapsible
        title="Modes"
        description="Interview: select a resume. Other modes: write a prompt and select a document."
        icon={LayoutTemplate}
        defaultOpen
      >
        <div className="space-y-5 px-1 pb-1">
          <div data-settings-anchor="modes">
            <ProfileModesPanel
              activeContextPromptId={panel.activeContextPromptId}
              onSelectPrompt={panel.onSelectPrompt}
            />
          </div>
          <div data-settings-anchor="mode-materials" className="space-y-5">
            {interview ? (
              <InterviewResumesSection
                resumes={panel.resumeLibrary}
                activeResumeId={panel.activeResumeId}
                busy={panel.resumeBusy}
                error={panel.resumeError}
                onUpload={panel.onUploadResume}
                onSelect={panel.onSelectResume}
                onChange={panel.onChangeResumes}
                onDelete={panel.onDeleteResume}
              />
            ) : null}
            {meetingLike ? (
              <MeetingMaterialsSection
                prompt={panel.meetingPrompt}
                documents={panel.meetingDocuments}
                activeDocumentId={panel.activeMeetingDocumentId}
                busy={panel.documentBusy}
                error={panel.documentError}
                onPromptChange={panel.onMeetingPromptChange}
                onUpload={panel.onUploadMeetingDocument}
                onSelect={panel.onSelectMeetingDocument}
                onChange={panel.onChangeMeetingDocuments}
                onDelete={panel.onDeleteMeetingDocument}
              />
            ) : null}
            {general ? (
              <GeneralPurposeSection
                purposes={panel.generalPurposes}
                activePurposeId={panel.activeGeneralPurposeId}
                busy={panel.documentBusy}
                error={panel.documentError}
                onCreate={panel.onCreatePurpose}
                onUpload={panel.onUploadPurposeDocument}
                onSelect={panel.onSelectPurpose}
                onChange={panel.onChangePurpose}
                onDelete={panel.onDeletePurpose}
              />
            ) : null}
          </div>
        </div>
      </SettingsCollapsible>
    </SettingsPage>
  )
}

export default memo(ProfileSettingsPanel)
